// =====================================================================
// POS · CARRITO DE VENTAS
// =====================================================================
// Controla la pantalla de venta:
//   1. Buscar productos (por nombre o escaneando el código de barras)
//   2. Armar el carrito (agregar, cambiar cantidad, descuento, quitar)
//      Cada producto puede venderse en varias presentaciones (unidad,
//      sobre, caja...). El inventario se cuenta en la unidad principal:
//      1 "Caja x 100" descuenta 100 unidades.
//   3. Ver info detallada de un producto (botón "i")
//   4. Cambiar el precio al vender (Opción B: todos pueden, queda en bitácora)
//   5. Cobrar (efectivo, Nequi, Davivienda, Daviplata, tarjeta, crédito, mixto)
//   6. Atajos de teclado físico (números, backspace, delete, +, -, Enter)
//   7. Registrar gastos sin salir del POS
//   8. Carrito persistente (no se pierde al navegar o cerrar)
//   9. VARIAS VENTAS A LA VEZ: pestañas "Venta 1", "Venta 2"... y botón +
//      para atender a otro cliente sin perder la venta que estaba a medias.
//
// VERSIÓN 1.1.5 (pedido de Fernando y su esposa, como en el programa anterior):
//   - Al agregar un producto, el cursor queda EN ESE PRODUCTO del carrito:
//     los números arman la cantidad (3 → 3; 3 y 0 → 30), Suprimir lo quita
//     (con "Deshacer") y Enter cobra.
//   - La búsqueda NO se borra al agregar: la lista queda a la vista. Si se
//     escriben letras, se reemplaza sola; la "X" la borra de un toque.
//   - El LECTOR de código de barras se reconoce porque "escribe" muchísimo más
//     rápido que una persona: lo escaneado entra al carrito sin tocar la búsqueda.
//   - Cada tarjeta muestra cuántos van en el carrito (el número verde).
// =====================================================================
(function () {
  'use strict';

  // ---------------------------------------------------------------
  // 1. ESTADO
  // ---------------------------------------------------------------
  let carrito = [];
  let seleccionado = -1;
  let modo = 'cantidad';         // 'cantidad', 'descuento' o 'precio'
  let buffer = '';
  let escribiendo = false;
  let categoria = '';
  let productosMostrados = [];
  let numeroBusqueda = 0;
  let formaPago = 'efectivo';
  let billetes = [];             // 1.1.21: billetes tocados al cobrar en efectivo (ver «BILLETES QUE SE SUMAN»)
  let cliente = { nombre: '', documento: '' };
  let nota = '';
  let cobrando = false;

  // ---------------------------------------------------------------
  // 2. AYUDAS
  // ---------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const peso = (n) => '$' + Math.round(n).toLocaleString('es-CO');
  const aPesos = (v) => Math.floor(v + 0.5);
  const csrf = () => (document.querySelector('input[name="_csrf"]') || {}).value || '';

  function esc(texto) {
    return String(texto == null ? '' : texto)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function aviso(texto) {
    const div = document.createElement('div');
    div.className = 'pos-toast';
    div.textContent = texto;
    document.body.appendChild(div);
    // Los avisos largos duran más en pantalla (1.1.21), para alcanzar a leerlos (máx. 8 s)
    setTimeout(() => div.remove(), Math.min(8000, 3000 + texto.length * 30));
  }

  const URL = {
    productos: $('url-api-productos') && $('url-api-productos').value,
    cobrar: $('url-api-cobrar') && $('url-api-cobrar').value,
    gasto: $('url-api-gasto') && $('url-api-gasto').value,
    ventas: $('url-ventas') && $('url-ventas').value,
    cotizaciones: $('url-cotizaciones') && $('url-cotizaciones').value,
    cotizacionCrear: $('url-cotizacion-crear') && $('url-cotizacion-crear').value,
    ultima: $('url-ultima-venta') && $('url-ultima-venta').value,
    inventario: $('url-inventario') && $('url-inventario').value,
    estaticos: ($('url-static-base') && $('url-static-base').value) || '/static/',
    // Termina en /0: JS cambia ese 0 por el id del producto (ver abrirInfoProducto)
    productoInfo: ($('url-api-producto-info') && $('url-api-producto-info').value) || '/pos/api/producto/0',
    // Vacío = este usuario no puede editar productos (solo administrador / director técnico)
    productoEditarApi: ($('url-api-producto-editar') && $('url-api-producto-editar').value) || '',
  };
  if (!URL.productos || !URL.cobrar) return;

  // VENTAS RÁPIDAS (versión 1.1.13): fotocopias, dulcería... (ver «VENTA LIBRE Y
  // VENTAS RÁPIDAS» más abajo). Se leen aquí arriba porque la búsqueda las usa
  // desde el primer momento. La lista llega en <script id="ventas-rapidas">.
  // CUENTAS (versión 1.1.14): [{valor:'nequi', texto:'Nequi'}, ...] con Daviplata, de app/formas_pago.py
  let CUENTAS = [];
  try { CUENTAS = JSON.parse(($('cuentas-pago') || {}).textContent || '[]'); } catch (e) { /* vacía */ }
  let ventasRapidas = [];
  try { ventasRapidas = JSON.parse(($('ventas-rapidas') || {}).textContent || '[]'); } catch (e) { /* vacía */ }
  // "Fotocopía" → "fotocopia": sin tildes (NFD separa la tilde y se borra) y en minúsculas
  const plano = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  const CAJA_ID = ($('pos-caja-id') && $('pos-caja-id').value) || 'default';
  const CLAVE_CARRITO = 'pos_carrito_caja_' + CAJA_ID;   // formato viejo (una sola venta)
  const CLAVE_VENTAS = 'pos_ventas_caja_' + CAJA_ID;     // formato nuevo (varias ventas)
  const MAX_VENTAS = 8;

  // Limpieza: borrar lo guardado de cajas anteriores (de otro turno)
  try {
    const aBorrar = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && ((k.startsWith('pos_carrito_caja_') && k !== CLAVE_CARRITO) ||
                (k.startsWith('pos_ventas_caja_') && k !== CLAVE_VENTAS))) {
        aBorrar.push(k);
      }
    }
    aBorrar.forEach(k => localStorage.removeItem(k));
  } catch (e) { /* silencio */ }

  // ---------------------------------------------------------------
  // VARIAS VENTAS ABIERTAS
  // ---------------------------------------------------------------
  // "ventas" es la lista de ventas abiertas; cada una tiene su carrito,
  // su cliente y su nota. "activa" es la posición de la que se ve.
  // Las variables carrito / cliente / nota de siempre apuntan a la venta
  // activa, así el resto del código no cambia.
  const ventaVacia = (id) => ({ id: id, carrito: [], cliente: { nombre: '', documento: '' }, nota: '' });
  let ventas = [ventaVacia(1)];
  let activa = 0;

  // Cargar lo guardado en el navegador (o el carrito del formato viejo)
  try {
    const guardado = JSON.parse(localStorage.getItem(CLAVE_VENTAS) || 'null');
    if (guardado && Array.isArray(guardado.ventas) && guardado.ventas.length) {
      ventas = guardado.ventas;
      activa = Math.min(Math.max(0, guardado.activa || 0), ventas.length - 1);
    } else {
      const viejo = JSON.parse(localStorage.getItem(CLAVE_CARRITO) || 'null');
      if (Array.isArray(viejo)) ventas[0].carrito = viejo;
    }
    localStorage.removeItem(CLAVE_CARRITO);
  } catch (e) { ventas = [ventaVacia(1)]; activa = 0; }
  carrito = ventas[activa].carrito;
  cliente = ventas[activa].cliente || { nombre: '', documento: '' };
  nota = ventas[activa].nota || '';

  // Carritos guardados antes de existir las presentaciones: eran todos "unidad principal"
  ventas.forEach((v) => v.carrito.forEach((it) => {
    if (it.factor == null) { it.factor = 1; it.presentacion_id = 0; it.presentacion = ''; }
    if (it.stock_base == null) it.stock_base = it.stock;
  }));

  // Guarda TODAS las ventas abiertas en el navegador: no se pierden si se
  // recarga la página, se cierra el navegador o se va la luz.
  function guardarCarrito() {
    ventas[activa].carrito = carrito;
    ventas[activa].cliente = cliente;
    ventas[activa].nota = nota;
    try {
      const hayAlgo = ventas.some((v) => v.carrito.length || v.cliente.nombre || v.nota);
      if (hayAlgo || ventas.length > 1) {
        localStorage.setItem(CLAVE_VENTAS, JSON.stringify({ ventas: ventas, activa: activa }));
      } else {
        localStorage.removeItem(CLAVE_VENTAS);
      }
    } catch (e) { /* si el navegador no deja guardar, seguimos sin guardar */ }
    pintarPestanas();
  }

  // Después de cobrar: la venta cobrada se cierra. Si había otras abiertas,
  // se pasa a la siguiente; si no, queda una venta nueva vacía.
  function limpiarCarrito() {
    ventas.splice(activa, 1);
    if (!ventas.length) ventas.push(ventaVacia(1));
    activa = Math.min(activa, ventas.length - 1);
    carrito = ventas[activa].carrito;
    cliente = ventas[activa].cliente;
    nota = ventas[activa].nota;
    seleccionado = -1;
    guardarCarrito();
  }

  // Cambiar a otra venta abierta (clic en su pestaña)
  function cambiarVenta(i) {
    if (i === activa || !ventas[i]) return;
    guardarCarrito();                 // primero se guarda la que se deja
    activa = i;
    carrito = ventas[i].carrito;
    cliente = ventas[i].cliente;
    nota = ventas[i].nota;
    seleccionado = -1;
    pintarCarrito();
    inputBusqueda.focus();
  }

  // Botón +: abre una venta nueva (para atender a otro cliente)
  function nuevaVenta() {
    if (ventas.length >= MAX_VENTAS) { aviso('Máximo ' + MAX_VENTAS + ' ventas abiertas a la vez.'); return; }
    guardarCarrito();
    const siguiente = ventas.reduce((m, v) => Math.max(m, v.id), 0) + 1;
    ventas.push(ventaVacia(siguiente));
    cambiarVenta(ventas.length - 1);
    aviso('Venta ' + siguiente + ' abierta. La anterior quedó guardada en su pestaña.');
  }

  // La ✕ de una pestaña: descarta esa venta (pregunta si tiene productos)
  async function cerrarVenta(i) {
    const v = ventas[i];
    if (!v) return;
    const lista = i === activa ? carrito : v.carrito;
    if (lista.length && !(await window.confirmar('¿Descartar la Venta ' + v.id + ' con ' + lista.length +
        ' producto(s)? No se cobra nada.', { textoAceptar: 'Descartar' }))) return;
    guardarCarrito();
    ventas.splice(i, 1);
    if (!ventas.length) ventas.push(ventaVacia(1));
    // Si se cerró una pestaña anterior a la activa, la activa corre una posición
    if (i < activa) activa -= 1;
    activa = Math.min(activa, ventas.length - 1);
    carrito = ventas[activa].carrito;
    cliente = ventas[activa].cliente;
    nota = ventas[activa].nota;
    seleccionado = -1;
    pintarCarrito();
  }

  // Dibuja las pestañas: "Venta 1 · 3", "Venta 2 · Juan · 1", y el botón +
  function pintarPestanas() {
    const caja = $('pos-ventas-tabs');
    if (!caja) return;
    caja.innerHTML = ventas.map((v, i) => {
      const lista = i === activa ? carrito : v.carrito;
      const n = lista.reduce((s, it) => s + 1, 0);
      const quien = v.cliente && v.cliente.nombre ? ' · ' + esc(v.cliente.nombre.split(' ')[0]) : '';
      return '<div class="pos-venta-tab' + (i === activa ? ' activa' : '') + '">' +
        '<button type="button" class="pos-venta-ir" data-venta="' + i + '" title="Ver esta venta">' +
          'Venta ' + v.id + quien + (n ? ' <span class="pos-venta-n">' + n + '</span>' : '') + '</button>' +
        (ventas.length > 1 || n ? '<button type="button" class="pos-venta-cerrar" data-cerrar="' + i +
          '" aria-label="Descartar la venta ' + v.id + '" title="Descartar esta venta">×</button>' : '') +
        '</div>';
    }).join('') +
      '<button type="button" class="pos-venta-nueva" id="pos-venta-nueva" title="Nueva venta: atender a otro cliente (F4)" ' +
      'aria-label="Nueva venta">+</button>';
  }

  const inputBusqueda = $('pos-input-busqueda');
  const grid = $('pos-grid');
  const contenedorCarrito = $('pos-carrito-items');
  const btnPago = $('btn-pago');

  // ---------------------------------------------------------------
  // 3. CÁLCULO DE UNA LÍNEA
  // ---------------------------------------------------------------
  function calcularLinea(it) {
    const bruto = it.cantidad * it.precio;
    const descuento = aPesos(bruto * it.descuento_pct / 100);
    const total = aPesos(bruto) - descuento;
    let base = total, iva = 0;
    if (it.iva_tipo === 'gravado' && it.iva_tarifa > 0) {
      base = aPesos(total / (1 + it.iva_tarifa / 100));
      iva = total - base;
    }
    return { descuento, total, base, iva };
  }

  // ---------------------------------------------------------------
  // 3b. ¿CUÁNTAS SE PUEDEN VENDER DE ESTA LÍNEA?
  // ---------------------------------------------------------------
  // El inventario (stock_base) está en unidades principales y lo comparten
  // todas las líneas del mismo producto. Ej: hay 120 tabletas; si ya hay
  // 1 caja x 100 en el carrito, de sobres x 10 solo caben (120-100)/10 = 2.
  function topeDe(it) {
    if (it.libre) return 1e9;   // venta libre: no sale del inventario, no hay tope
    const otras = carrito.reduce((suma, x) =>
      (x !== it && x.producto_id === it.producto_id) ? suma + x.cantidad * x.factor : suma, 0);
    const libres = Math.max(0, it.stock_base - otras);
    return Math.floor(libres / it.factor * 100 + 1e-9) / 100;   // 2 decimales hacia abajo
  }
  function avisoTope(it) {
    const tope = topeDe(it);
    aviso(it.factor === 1
      ? 'Solo hay ' + (+tope.toFixed(2)) + ' disponible(s).'
      : 'Solo alcanza para ' + (+tope.toFixed(2)) + ' ' + it.presentacion +
        ' (hay ' + (+it.stock_base.toFixed(2)) + ' unidades).');
  }

  // ---------------------------------------------------------------
  // 4. BUSCAR PRODUCTOS
  // ---------------------------------------------------------------
  async function buscar(desdeEnter) {
    const miNumero = ++numeroBusqueda;
    const q = inputBusqueda.value.trim();
    const url = URL.productos + '?q=' + encodeURIComponent(q) + '&cat=' + encodeURIComponent(categoria);
    try {
      const resp = await fetch(url, { credentials: 'same-origin' });
      const json = await resp.json();
      if (miNumero !== numeroBusqueda || !json.ok) return;
      productosMostrados = json.productos;
      pintarProductos();
      if (desdeEnter) {
        // Versión 1.1.13: lo escrito es una VENTA RÁPIDA (ej. "fotocopia") y no un producto
        const rapidas = categoria ? [] : rapidasQueCoinciden(q);
        if (!json.productos.length && rapidas.length === 1) { agregarVentaRapida(rapidas[0]); return; }
        if (json.productos.length === 1 && !rapidas.length) {
          // Si se escaneó el código de una presentación (ej: la caja), se agrega esa.
          // Versión 1.1.5: la búsqueda se queda escrita (se borra con la X).
          agregar(json.productos[0], json.presentacion_id);
        } else if (json.productos.length === 0 && !rapidas.length) {
          // 1.1.21: si el código es de un producto DESACTIVADO, el servidor lo dice
          aviso(json.desactivado || 'No se encontró ningún producto.');
        }
      }
    } catch (e) {
      aviso('No se pudo buscar: ' + e.message);
    }
  }

  // Número en cada tarjeta: cuántos van en el carrito de ese producto (versión 1.1.5).
  // Suma las cantidades de todas sus líneas (ej. 2 Tableta + 1 Sobre = 3).
  // No se repintan las tarjetas: solo se pone o se quita el numerito.
  function actualizarInsignias() {
    const cuantos = {};
    carrito.forEach((it) => {
      if (it.libre) {
        // Venta libre escrita a mano: no tiene tarjeta. Venta rápida: su tarjeta es "r" + número
        if (it.venta_rapida_id) cuantos['r' + it.venta_rapida_id] = (cuantos['r' + it.venta_rapida_id] || 0) + it.cantidad;
        return;
      }
      cuantos[it.producto_id] = (cuantos[it.producto_id] || 0) + it.cantidad;
    });
    grid.querySelectorAll('.pos-card').forEach((tarjeta) => {
      const clave = tarjeta.dataset.rapida ? 'r' + tarjeta.dataset.rapida : +tarjeta.dataset.id;
      const n = cuantos[clave] || 0;
      let insignia = tarjeta.querySelector('.pos-card-cant');
      if (!n) { if (insignia) insignia.remove(); return; }
      if (!insignia) {
        insignia = document.createElement('span');
        insignia.className = 'pos-card-cant';
        insignia.title = 'Van en el carrito';
        tarjeta.appendChild(insignia);
      }
      insignia.textContent = +n.toFixed(2);
    });
  }

  // LECTOR DE CÓDIGO DE BARRAS (versión 1.1.5): busca ESE código y lo agrega,
  // sin cambiar lo que estaba escrito en el buscador ni la lista de tarjetas.
  async function escanear(codigo) {
    const url = URL.productos + '?q=' + encodeURIComponent(codigo) + '&cat=';
    try {
      const resp = await fetch(url, { credentials: 'same-origin' });
      const json = await resp.json();
      if (!json.ok) return;
      if (json.productos.length === 1) agregar(json.productos[0], json.presentacion_id);
      else aviso(json.desactivado || ('No se encontró ningún producto con el código ' + codigo + '.'));
    } catch (e) {
      aviso('No se pudo buscar el código: ' + e.message);
    }
  }

  // Tarjeta de una VENTA RÁPIDA (versión 1.1.13): va de primera cuando lo escrito
  // coincide (ej. "fotoc" → Fotocopia). Se reconoce por data-rapida.
  function tarjetaRapida(v) {
    return '<div class="pos-card pos-card-rapida" data-rapida="' + v.id + '" title="Venta rápida: no sale del inventario">' +
      '<div class="pos-card-img"><span class="pos-card-img-vacia">⚡</span></div>' +
      '<div class="pos-card-info">' +
        '<div class="pos-card-nombre">' + esc(v.nombre) + '</div>' +
        '<div class="pos-card-codigo">Venta rápida · sin inventario</div>' +
        '<div class="pos-card-precio">' + (v.precio > 0 ? peso(v.precio) : '<small>escribir valor</small>') + '</div>' +
      '</div></div>';
  }

  function pintarProductos() {
    const rapidas = categoria ? [] : rapidasQueCoinciden(inputBusqueda.value);
    if (!productosMostrados.length && !rapidas.length) {
      grid.innerHTML = '<p class="suave" style="padding:2rem;text-align:center;grid-column:1/-1">No hay productos para mostrar.</p>';
      return;
    }
    grid.innerHTML = rapidas.map(tarjetaRapida).join('') + productosMostrados.map((p) => {
      const agotado = p.stock <= 0;
      const imagen = p.imagen
        ? '<img src="' + esc(URL.estaticos + p.imagen) + '" alt="">'
        : '<span class="pos-card-img-vacia">💊</span>';
      const etiquetas =
        (p.control_especial ? ' 🔒' : '') + (p.requiere_formula ? ' 📋' : '');
      // "Sirve para": se muestra cuando se buscó por síntoma, es decir, cuando
      // lo escrito NO está en el nombre pero sí en los usos del producto.
      const buscado = inputBusqueda.value.trim().toLowerCase();
      const porSintoma = buscado && p.usos && p.usos.length &&
        !p.nombre.toLowerCase().includes(buscado.split(' ')[0]);
      const sirvePara = porSintoma
        ? '<div class="pos-card-usos" title="' + esc(p.usos.join(', ')) + '">🩺 ' + esc(p.usos.join(' · ')) + '</div>'
        : '';
      return '<div class="pos-card' + (agotado ? ' agotado' : '') + '" data-id="' + p.id + '">' +
        '<button type="button" class="pos-card-info-btn" data-info-id="' + p.id + '" title="Ver información del producto">i</button>' +
        '<div class="pos-card-img">' + imagen + '</div>' +
        '<div class="pos-card-info">' +
          '<div class="pos-card-nombre">' + esc(p.nombre) + esc(etiquetas) + '</div>' +
          // Concentración y LABORATORIO (para distinguir productos que se llaman igual)
          '<div class="pos-card-codigo">' + esc(p.concentracion || p.codigo) + ' ' +
            window.chipLaboratorio(p.laboratorio) + '</div>' +
          sirvePara +
          // Otras presentaciones: el chip se puede tocar para escoger (data-elegir)
          (vendibles(p).length > 1
            ? '<div class="pos-card-pres" data-elegir="' + p.id + '" title="Tocar para escoger cómo venderlo">📦 ' +
              (defectoDe(p).id ? 'Otras: ' : 'También: ') +
              esc(vendibles(p).filter((x) => x.id !== defectoDe(p).id).map((x) => x.nombre).join(' · ')) + '</div>'
            : '') +
          // Stock en la unidad en que se vende (ej: "29 Sobre x 10 + 5 Tableta")
          '<div class="pos-card-stock">' + (agotado ? 'Agotado' : 'Hay: ' + esc(textoExistencias(p, p.stock))) + '</div>' +
          // Precio de lo que se vende al tocar (ej: "Sobre x 10 · $2.000")
          '<div class="pos-card-precio">' + (defectoDe(p).id ? '<small>' + esc(defectoDe(p).nombre) + '</small> ' : '') +
            peso(defectoDe(p).precio) + '</div>' +
        '</div></div>';
    }).join('');
    actualizarInsignias();      // el numerito de cuántos van en el carrito
  }

  // ---------------------------------------------------------------
  // 5. CARRITO
  // ---------------------------------------------------------------
  // presentacionId: 0 = unidad principal; otro número = sobre, caja...
  // Si no se indica y el producto tiene varias presentaciones, se pregunta.
  // Presentaciones que el POS puede vender (sin la pasta suelta si no se vende suelto)
  function vendibles(prod) {
    return (prod.presentaciones || []).filter((x) => x.vendible !== false);
  }

  // "295 tabletas" dicho como se vende: "29 Sobre x 10 + 5 Tableta"
  // (igual que presentaciones.texto_existencias en Python)
  function textoExistencias(prod, cantidad) {
    const opciones = prod.presentaciones || [];
    const base = opciones[0] ? opciones[0].nombre : 'unidades';
    const pres = defectoDe(prod);
    const n = (x) => String(+x.toFixed(2)).replace('.', ',');
    if (!pres || !(pres.factor > 1) || cantidad <= 0) return n(cantidad) + ' ' + base;
    const enteros = Math.floor(cantidad / pres.factor + 1e-9);
    const resto = +(cantidad - enteros * pres.factor).toFixed(4);
    const partes = [];
    if (enteros) partes.push(enteros + ' ' + pres.nombre);
    if (resto > 1e-9) partes.push(n(resto) + ' ' + base);
    return partes.join(' + ');
  }

  // La presentación que se vende al tocar la tarjeta (ficha: "Se vende normalmente por")
  function defectoDe(prod) {
    const opciones = prod.presentaciones || [];
    return opciones.find((x) => x.id === prod.presentacion_defecto) ||
      opciones[0] || { id: 0, nombre: '', factor: 1, precio: prod.precio };
  }

  function agregar(prod, presentacionId) {
    if (prod.control_especial) {
      aviso('Medicamento de control especial: aún no se puede vender desde el POS.');
      return;
    }
    if (prod.stock <= 0) { aviso('Producto agotado.'); return; }

    // Solo las presentaciones que se pueden vender (si no se vende suelto,
    // la unidad mínima no aparece: vendible = false)
    const opciones = prod.presentaciones && prod.presentaciones.length
      ? prod.presentaciones.filter((x) => x.vendible !== false)
      : [{ id: 0, nombre: '', factor: 1, precio: prod.precio }];
    if (presentacionId != null && !opciones.some((x) => x.id === presentacionId)) {
      presentacionId = prod.presentacion_defecto;     // ej. escanearon el código de la pasta
    }
    if (presentacionId == null) {
      // Si la ficha dice "vender por defecto como Sobre x 10", se agrega directo.
      // Si no, y hay varias presentaciones, se pregunta "¿Cómo lo vendes?".
      if (prod.presentacion_defecto) presentacionId = prod.presentacion_defecto;
      else if (opciones.length > 1) { elegirPresentacion(prod); return; }
      else presentacionId = opciones[0].id;
    }
    const pres = opciones.find((x) => x.id === presentacionId) || opciones[0];

    // Todas las líneas de este producto conocen el stock más reciente
    carrito.forEach((x) => { if (x.producto_id === prod.id) x.stock_base = prod.stock; });

    let pos = carrito.findIndex((i) => i.producto_id === prod.id && i.presentacion_id === pres.id);
    if (pos >= 0) {
      if (carrito[pos].cantidad + 1 > topeDe(carrito[pos])) avisoTope(carrito[pos]);
      else carrito[pos].cantidad += 1;
    } else {
      const nueva = {
        producto_id: prod.id, codigo: prod.codigo, nombre: prod.nombre,
        concentracion: prod.concentracion, precio: pres.precio,
        precio_original: pres.precio, motivo_precio: null,
        iva_tipo: prod.iva_tipo, iva_tarifa: prod.iva_tarifa,
        requiere_formula: prod.requiere_formula,
        // Presentación: nombre solo se muestra si el producto tiene varias
        presentacion_id: pres.id, factor: pres.factor,
        presentacion: opciones.length > 1 ? pres.nombre : '',
        stock_base: prod.stock, cantidad: 1, descuento_pct: 0,
      };
      if (topeDe(nueva) < 1) { avisoTope(nueva); return; }
      carrito.push(nueva);
      pos = carrito.length - 1;
      if (prod.requiere_formula) aviso('📋 Requiere fórmula médica: verifícala antes de entregar.');
    }
    seleccionar(pos);
    quedarseEnElCarrito();
    pintarCarrito();
  }

  // Versión 1.1.5: después de agregar, el cursor queda EN EL PRODUCTO (no en el
  // buscador). Así el siguiente número que se escriba es su cantidad (3 → 3).
  // "blur" = sacar el cursor del buscador. Las teclas las recibe entonces el
  // "teclado físico global" (sección 6b), que las manda al carrito.
  function quedarseEnElCarrito() {
    if (modo !== 'cantidad') { modo = 'cantidad'; marcarModo(); }   // los números son cantidad
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  }

  // Suprimir: quita la línea DE UNA VEZ y muestra "Deshacer" unos segundos
  // (versión 1.1.5; antes preguntaba "¿Quitar...?" y era más lento en el mostrador).
  function quitarConDeshacer(pos) {
    const it = carrito[pos];
    if (!it) return;
    carrito.splice(pos, 1);
    // El cursor pasa al último producto que quede (como en el programa anterior)
    seleccionar(carrito.length ? carrito.length - 1 : -1);
    pintarCarrito();
    avisoDeshacer('Se quitó "' + it.nombre + '".', () => {
      carrito.splice(Math.min(pos, carrito.length), 0, it);   // vuelve a su puesto
      seleccionar(carrito.indexOf(it));
      pintarCarrito();
    });
  }

  // Aviso con botón "Deshacer" (dura 6 segundos). Solo hay uno a la vez.
  function avisoDeshacer(texto, alDeshacer) {
    const anterior = document.querySelector('.pos-toast-deshacer');
    if (anterior) anterior.remove();
    const div = document.createElement('div');
    div.className = 'pos-toast pos-toast-deshacer';
    const span = document.createElement('span');
    span.textContent = texto + ' ';
    const boton = document.createElement('button');
    boton.type = 'button';
    boton.textContent = '↶ Deshacer';
    boton.addEventListener('mousedown', (e) => e.preventDefault());   // no robar el cursor
    boton.addEventListener('click', () => { div.remove(); alDeshacer(); });
    div.append(span, boton);
    document.body.appendChild(div);
    setTimeout(() => div.remove(), 6000);
  }

  // Pregunta con la ventana del programa y, si acepta, quita esa línea del carrito
  function quitarConConfirmacion(pos) {
    const it = carrito[pos];
    if (!it) return;
    window.confirmar('¿Quitar "' + it.nombre + '" del carrito?', { textoAceptar: 'Quitar' }).then((ok) => {
      if (!ok) return;
      carrito.splice(carrito.indexOf(it), 1);
      seleccionado = -1;
      pintarCarrito();
    });
  }

  function seleccionar(pos) {
    seleccionado = pos;
    escribiendo = false;
    buffer = '';
  }

  function pintarCarrito() {
    if (!carrito.length) {
      contenedorCarrito.innerHTML =
        '<p class="suave" style="text-align:center;padding:2rem 1rem">Carrito vacío.<br>Busca un producto para comenzar.</p>';
    } else {
      contenedorCarrito.innerHTML = carrito.map((it, i) => {
        const l = calcularLinea(it);
        const detalle = [
          it.libre ? 'Venta libre' + (it.iva_tarifa > 0 ? ' · IVA ' + it.iva_tarifa + '%' : '') : '',
          it.presentacion ? '📦 ' + it.presentacion : '',
          it.concentracion,
          peso(it.precio) + ' c/u',
          it.descuento_pct > 0 ? 'desc. ' + it.descuento_pct + '%' : '',
          it.requiere_formula ? '📋 fórmula' : '',
        ].filter(Boolean).join(' · ');
        const cambioPrecio = it.precio_original != null && Math.abs(it.precio - it.precio_original) > 0.01;
        const badgePrecio = cambioPrecio
          ? '<span class="pos-item-badge-precio" title="Precio editado: era ' + peso(it.precio_original) + '">✏️ precio editado</span>'
          : '';
        return '<div class="pos-item' + (i === seleccionado ? ' seleccionado' : '') + '" data-idx="' + i + '">' +
          '<div><div class="pos-item-nombre">' + esc(it.nombre) + '</div>' +
          '<div class="pos-item-presentacion">' + esc(detalle) + '</div>' + badgePrecio + '</div>' +
          '<div class="pos-item-precio">' + peso(l.total) + '</div>' +
          '<div class="pos-item-cant">' +
            '<button type="button" data-a="menos">−</button>' +
            '<span>' + (+it.cantidad.toFixed(2)) + '</span>' +
            '<button type="button" data-a="mas">+</button></div>' +
          '<div class="pos-item-acciones"><button type="button" class="pos-item-eliminar" data-a="eliminar" title="Quitar">🗑</button></div>' +
          '</div>';
      }).join('');
    }

    let subtotal = 0, descuento = 0, iva = 0, total = 0;
    carrito.forEach((it) => {
      const l = calcularLinea(it);
      subtotal += l.base; descuento += l.descuento; iva += l.iva; total += l.total;
    });
    $('pos-subtotal').textContent = peso(subtotal);
    $('pos-descuento').textContent = peso(descuento);
    $('pos-iva').textContent = peso(iva);
    $('pos-total').textContent = peso(total);
    btnPago.disabled = carrito.length === 0;
    btnPago.textContent = carrito.length ? '💵 PAGO ' + peso(total) : '💵 PAGO';
    // Botón flotante del celular ("Carrito 3 · $6.000 · Ver"): se esconde si está vacío
    const barra = $('pos-ir-carrito');
    if (barra) {
      barra.classList.toggle('vacio', !carrito.length);
      $('pos-ir-n').textContent = carrito.length;
      $('pos-ir-total').textContent = peso(total);
    }
    actualizarInsignias();      // cuántos van en el carrito, en cada tarjeta
    guardarCarrito();
  }

  function totalVenta() {
    return carrito.reduce((suma, it) => suma + calcularLinea(it).total, 0);
  }

  contenedorCarrito.addEventListener('click', (e) => {
    const fila = e.target.closest('.pos-item');
    if (!fila) return;
    const pos = +fila.dataset.idx;
    const it = carrito[pos];
    const accion = e.target.dataset.a;
    if (accion === 'mas') {
      if (it.cantidad + 1 > topeDe(it)) avisoTope(it);
      else it.cantidad += 1;
    } else if (accion === 'menos') {
      if (it.cantidad > 1) it.cantidad -= 1;
    } else if (accion === 'eliminar') {
      carrito.splice(pos, 1);
      seleccionado = -1;
      pintarCarrito();
      return;
    }
    seleccionar(pos);
    pintarCarrito();
    inputBusqueda.blur();
  });

  contenedorCarrito.addEventListener('mousedown', () => inputBusqueda.blur());

  // ---------------------------------------------------------------
  // 6. TECLADO NUMÉRICO
  // ---------------------------------------------------------------
  function marcarModo() {
    document.querySelectorAll('.pos-numpad-accion').forEach((b) => {
      b.classList.toggle('activo', b.dataset.key === modo);
    });
  }

  function teclear(tecla) {
    if (tecla === 'cantidad' || tecla === 'descuento' || tecla === 'precio') {
      modo = tecla;
      escribiendo = false;
      buffer = '';
      marcarModo();
      return;
    }
    if (tecla === 'borrar-todo') {
      // window.confirmar (base.html) muestra la ventana del programa y responde después
      if (carrito.length) {
        window.confirmar('¿Vaciar el carrito?').then((ok) => {
          // Vaciar = quitar los productos de ESTA venta (la pestaña sigue abierta)
          if (ok) { carrito.splice(0); seleccionado = -1; pintarCarrito(); }
        });
      }
      return;
    }
    const it = carrito[seleccionado];
    if (!it) { aviso('Primero toca un producto del carrito.'); return; }

    let texto = escribiendo ? buffer : '';
    if (tecla === 'borrar') texto = texto.slice(0, -1);
    else if (tecla === '.') { if (!texto.includes('.')) texto += (texto === '' ? '0' : '') + '.'; }
    else texto += tecla;
    escribiendo = true;
    buffer = texto;

    let valor = parseFloat(texto) || 0;
    if (modo === 'cantidad') {
      if (valor > topeDe(it)) {
        avisoTope(it);
        valor = topeDe(it); buffer = String(valor);
      }
      it.cantidad = Math.max(1, valor);
    } else if (modo === 'descuento') {
      if (valor > 100) { valor = 100; buffer = '100'; }
      it.descuento_pct = valor;
    } else if (modo === 'precio') {
      it.precio = Math.max(0, valor);
    }
    pintarCarrito();
  }

  document.querySelectorAll('.pos-numpad button').forEach((b) => {
    b.addEventListener('mousedown', () => inputBusqueda.blur());
    b.addEventListener('click', () => teclear(b.dataset.key));
  });
  marcarModo();

  // ---------------------------------------------------------------
  // 6b. TECLADO FÍSICO GLOBAL
  // ---------------------------------------------------------------
  // Si el foco NO está en un input, capturamos las teclas y las
  // dirigimos al carrito/numpad. Esto permite usar el teclado numérico
  // físico sin que el texto vaya a la barra de búsqueda.
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    // Si hay alguna ventana abierta (info, editar, pago, gasto...), el teclado es de ella
    if (document.querySelector('[id^="modal-"]:not(.modal-oculto)')) return;

    const key = e.key;

    // ---- ¿Es el LECTOR de código de barras? (versión 1.1.5) ----
    // El lector "escribe" un carácter cada pocos milisegundos y termina con Enter.
    // Una persona tarda mucho más entre tecla y tecla. Por eso cada carácter se
    // guarda un momentito (lectorEsperar) antes de decidir qué es:
    //   - si llegan muy seguidos (lector)  → al final se escanea el código;
    //   - si no (persona)                  → números = cantidad, letras = buscar.
    if (key.length === 1 && /\S/.test(key) && !(key === '+' || key === '-' || key === '=' || key === '_')) {
      e.preventDefault();
      lectorGuardar(key);
      return;
    }
    if (key === 'Enter' && lector.texto) {
      e.preventDefault();
      lectorTerminar(true);      // el Enter del lector (o de la persona después de escribir)
      return;
    }

    // F2 = cobrar · F3 = enfocar buscador
    if (key === 'F2') { e.preventDefault(); if (carrito.length) abrirPago(); return; }
    if (key === 'F3') { e.preventDefault(); inputBusqueda.focus(); inputBusqueda.select(); return; }

    // Enter = cobrar
    if (key === 'Enter') { e.preventDefault(); if (carrito.length) abrirPago(); return; }

    // Escape = deseleccionar
    if (key === 'Escape') {
      seleccionado = -1; pintarCarrito();
      document.querySelectorAll('.modal-oculto').forEach(m => {});
      return;
    }

    // Backspace = borrar dígito o reducir cantidad
    if (key === 'Backspace') {
      e.preventDefault();
      const it = carrito[seleccionado];
      if (escribiendo && buffer) {
        // Borrar último dígito del número que se está escribiendo
        buffer = buffer.slice(0, -1);
        if (it) {
          let valor = parseFloat(buffer) || 0;
          if (modo === 'cantidad') it.cantidad = Math.max(1, valor);
          else if (modo === 'precio') it.precio = Math.max(0, valor);
          else it.descuento_pct = Math.min(100, Math.max(0, valor));
        }
        pintarCarrito();
      } else if (it) {
        // Reducir cantidad. Si queda en 0, preguntar para eliminar.
        if (it.cantidad > 1) {
          it.cantidad -= 1;
          pintarCarrito();
        } else {
          quitarConDeshacer(seleccionado);
        }
      }
      return;
    }

    // Delete / Supr = eliminar producto seleccionado
    if (key === 'Delete') {
      e.preventDefault();
      if (carrito[seleccionado]) quitarConDeshacer(seleccionado);
      return;
    }

    // + = aumentar cantidad
    if (key === '+' || key === '=') {
      e.preventDefault();
      const it = carrito[seleccionado];
      if (it) {
        if (it.cantidad + 1 > topeDe(it)) avisoTope(it);
        else { it.cantidad += 1; pintarCarrito(); }
      }
      return;
    }

    // - = disminuir cantidad
    if (key === '-' || key === '_') {
      e.preventDefault();
      const it = carrito[seleccionado];
      if (it && it.cantidad > 1) { it.cantidad -= 1; pintarCarrito(); }
      return;
    }

  });

  // ---------------------------------------------------------------
  // 6c. LECTOR DE CÓDIGO DE BARRAS vs. PERSONA (versión 1.1.5)
  // ---------------------------------------------------------------
  const LECTOR_MS = 35;        // el lector manda un carácter cada ~5-20 ms; una persona, cada 100+ ms
  const LECTOR_ESPERA = 70;    // cuánto se espera para decidir (no se nota al escribir)
  const lector = { texto: '', rapido: false, ultima: 0, reloj: null };

  // Guarda un carácter que llegó con el cursor FUERA del buscador
  function lectorGuardar(caracter) {
    const ahora = performance.now();
    if (lector.texto && ahora - lector.ultima < LECTOR_MS) lector.rapido = true;
    lector.ultima = ahora;
    lector.texto += caracter;
    clearTimeout(lector.reloj);
    lector.reloj = setTimeout(() => lectorTerminar(false), LECTOR_ESPERA);
  }

  // Decide qué era lo guardado. conEnter = se oprimió Enter al final.
  function lectorTerminar(conEnter) {
    clearTimeout(lector.reloj);
    const texto = lector.texto;
    const esLector = lector.rapido && texto.length >= 4;
    lector.texto = ''; lector.rapido = false;
    if (!texto) return;
    if (esLector) { escanear(texto); return; }       // código de barras → al carrito
    // Lo escribió una persona. Si no hay producto marcado en el carrito, todo
    // va al buscador (ej. un código escrito a mano).
    if (!carrito[seleccionado]) { irAlBuscador(texto); return; }
    // Hay producto marcado: carácter por carácter
    for (let i = 0; i < texto.length; i++) {
      const c = texto[i];
      if (/^[0-9]$/.test(c) || c === '.' || c === ',') {
        teclear(c === ',' ? '.' : c);                // números = cantidad del producto marcado
      } else {
        // Letras = buscar otro producto: el resto va al buscador y REEMPLAZA lo anterior
        irAlBuscador(texto.slice(i));
        return;
      }
    }
    if (conEnter && carrito.length) abrirPago();      // "3" y Enter = cantidad y cobrar
  }

  // Pasa el cursor al buscador con un texto nuevo (reemplaza la búsqueda anterior)
  function irAlBuscador(texto) {
    inputBusqueda.value = texto;
    inputBusqueda.focus();
    actualizarX();
    clearTimeout(temporizador);
    temporizador = setTimeout(() => buscar(false), BUSQUEDA_MS);
  }

  // ---------------------------------------------------------------
  // 7. COBRAR
  // ---------------------------------------------------------------
  const modalPago = $('modal-pago');

  // ¿El cajero cambió el precio de esta línea respecto al precio normal?
  function cambioDePrecio(it) {
    return it.precio_original != null && Math.abs(it.precio - it.precio_original) > 0.01;
  }

  // Opción B: cualquiera puede cambiar un precio, pero SIEMPRE con un motivo.
  // Recorre el carrito y, por cada precio cambiado que aún no tenga motivo,
  // lo pregunta. Devuelve false si el cajero cancela (entonces no se cobra).
  // "async" = la función puede esperar (await) a que el cajero responda
  // en la ventana del programa. Por eso quien la llama usa "await".
  async function pedirMotivosDePrecio() {
    for (const it of carrito) {
      if (!cambioDePrecio(it)) { it.motivo_precio = null; continue; }
      if (!(it.precio > 0)) {
        aviso('"' + it.nombre + '" quedó con precio 0. Corrígelo antes de cobrar.');
        return false;
      }
      // Si ya dio un motivo para ESTE mismo precio, no se lo volvemos a pedir.
      if (it.motivo_precio && it.motivo_precio_valor === it.precio) continue;
      // Ventana propia (ui.js) en vez de prompt() del navegador
      const datos = await window.pedirDatos({
        titulo: 'Motivo del cambio de precio',
        texto: '"' + it.nombre + '": de ' + peso(it.precio_original) + ' a ' + peso(it.precio) + '.',
        campos: [{ nombre: 'motivo', etiqueta: 'Motivo (obligatorio)', minimo: 3, maximo: 200,
                   placeholder: 'Ej: descuento a cliente frecuente' }],
        textoAceptar: 'Continuar',
      });
      if (datos === null) {
        aviso('Sin motivo no se puede cambiar un precio.');
        return false;
      }
      it.motivo_precio = datos.motivo;
      it.motivo_precio_valor = it.precio;   // recordamos para qué precio fue el motivo
    }
    guardarCarrito();
    return true;
  }

  async function abrirPago() {
    if (carrito.some((i) => !(i.cantidad > 0))) {
      aviso('Hay un producto con cantidad 0. Corrígelo o quítalo.');
      return;
    }
    if (!carrito.length) return;
    if (!(await pedirMotivosDePrecio())) return;
    $('pago-total').textContent = peso(totalVenta());
    $('pago-form').style.display = '';
    $('pago-exito').style.display = 'none';
    $('pago-error').style.display = 'none';
    $('pago-recibido').value = '';
    billetes = [];                       // 1.1.21: la cuenta de billetes empieza vacía
    pintarBilletes();
    // El pago mixto empieza en blanco en cada cobro
    document.querySelectorAll('.mixto-monto').forEach((i) => { i.value = ''; });
    $('mixto-recibido').value = '';
    clienteCredito = null;              // cada cobro empieza sin cliente de crédito
    elegirForma('efectivo');
    actualizarCambio();
    modalPago.classList.remove('modal-oculto');
    $('pago-recibido').focus();
  }

  function cerrarPago() { modalPago.classList.add('modal-oculto'); inputBusqueda.focus(); }

  // Versión 1.1.28 (pedido de Fernando): al TERMINAR una venta, la barra de búsqueda queda
  // limpia y con el cursor adentro, para que lo que se escriba sea la búsqueda nueva
  // (antes quedaba lo del cliente anterior y había que borrarlo a mano).
  // Se usa solo después de cobrar; si se cancela el cobro, la búsqueda queda como estaba.
  function cerrarPagoYEmpezarOtra() {
    modalPago.classList.add('modal-oculto');
    inputBusqueda.value = '';              // se borra lo que había escrito
    actualizarX();                         // se esconde la «X»
    clearTimeout(temporizador);
    buscar(false);                         // vuelve a mostrar todos los productos
    inputBusqueda.focus();                 // y el cursor queda listo en la barra
  }

  function elegirForma(forma) {
    formaPago = forma;
    document.querySelectorAll('.pos-pago-metodo').forEach((b) => {
      b.classList.toggle('activo', b.dataset.forma === forma);
    });
    $('pago-efectivo').style.display = forma === 'efectivo' ? '' : 'none';
    // Mixto: se ven los campos de cada cuenta y Tarjeta (el resto es efectivo)
    $('pago-mixto').hidden = forma !== 'mixto';
    if (forma === 'mixto') {
      actualizarMixto();
      const primero = document.querySelector('.mixto-monto');
      if (primero) primero.focus();
    }
    // Crédito: se muestra el buscador de clientes de Cartera
    $('pago-credito').hidden = forma !== 'credito';
    if (forma === 'credito') {
      pintarClienteCredito();
      if (!clienteCredito) { $('credito-buscar').value = ''; buscarClientesCredito(''); $('credito-buscar').focus(); }
    }
  }

  // ---------------------------------------------------------------
  // 7b. VENTA A CRÉDITO: escoger el cliente (ver app/cartera.py)
  // ---------------------------------------------------------------
  let clienteCredito = null;          // el cliente escogido para esta venta a crédito
  let ultimosClientes = [];           // resultados de la última búsqueda
  let esperaBusqueda = null;

  // Pide al servidor los clientes que coinciden con lo escrito
  async function buscarClientesCredito(q) {
    try {
      const resp = await fetch($('url-api-clientes').value + '?q=' + encodeURIComponent(q),
                               { credentials: 'same-origin' });
      const json = await resp.json();
      ultimosClientes = json.clientes || [];
    } catch (e) { ultimosClientes = []; }
    const caja = $('credito-resultados');
    if (!ultimosClientes.length) {
      caja.innerHTML = '<p class="suave" style="margin:.3rem 0">No hay clientes con ese nombre. ' +
        'Regístralos en Cartera → Nuevo cliente.</p>';
      return;
    }
    caja.innerHTML = ultimosClientes.map((c, i) =>
      '<button type="button" class="credito-opcion" data-i="' + i + '">' +
        '<strong>' + esc(c.nombre) + '</strong>' +
        '<span>' + esc(c.documento || c.telefono || '') + '</span>' +
        '<small>' + (c.saldo > 0.5 ? 'debe ' + peso(c.saldo) : 'al día') +
        (c.disponible != null ? ' · disponible ' + peso(Math.max(c.disponible, 0)) : ' · sin límite') + '</small>' +
      '</button>').join('');
  }

  // Muestra la tarjeta del cliente escogido (o el buscador si no hay)
  function pintarClienteCredito() {
    const tarjeta = $('credito-elegido');
    const buscar = $('credito-buscar').closest('label');
    if (!clienteCredito) {
      tarjeta.hidden = true; buscar.hidden = false; $('credito-resultados').hidden = false;
      return;
    }
    const c = clienteCredito;
    const despues = c.saldo + totalVenta();
    const pasa = c.disponible != null && totalVenta() > c.disponible + 0.5;
    tarjeta.innerHTML = '<div><strong>' + esc(c.nombre) + '</strong> ' + esc(c.documento || '') + '<br>' +
      '<small>Debe ' + peso(c.saldo) + ' · con esta venta quedará debiendo <strong>' + peso(despues) + '</strong>' +
      (c.cupo != null ? ' · cupo ' + peso(c.cupo) : '') + '</small>' +
      (pasa ? '<br><small class="credito-sin-cupo">No le alcanza el cupo: le quedan ' +
        peso(Math.max(c.disponible, 0)) + '.</small>' : '') + '</div>' +
      '<button type="button" class="boton secundario" id="credito-cambiar">Cambiar</button>';
    tarjeta.hidden = false; buscar.hidden = true; $('credito-resultados').hidden = true;
    $('credito-cambiar').addEventListener('click', () => {
      clienteCredito = null; pintarClienteCredito(); $('credito-buscar').focus();
    });
  }

  $('credito-buscar').addEventListener('input', (e) => {
    clearTimeout(esperaBusqueda);       // espera a que deje de escribir (300 ms)
    esperaBusqueda = setTimeout(() => buscarClientesCredito(e.target.value.trim()), 300);
  });
  $('credito-resultados').addEventListener('click', (e) => {
    const b = e.target.closest('.credito-opcion');
    if (!b) return;
    clienteCredito = ultimosClientes[+b.dataset.i];
    pintarClienteCredito();
  });

  // ---------------------------------------------------------------
  // 7c. PAGO MIXTO (versión 1.1.3): parte por las cuentas o tarjeta, resto en efectivo
  // ---------------------------------------------------------------
  // Lee lo que se escribió en cada cuenta y Tarjeta: { nequi: 20000, ... }
  function pagosMixtos() {
    const pagos = {};
    document.querySelectorAll('.mixto-monto').forEach((i) => {
      const n = parseFloat(i.value);
      if (n > 0) pagos[i.dataset.forma] = n;
    });
    return pagos;
  }
  // Lo que falta para el total = lo que se paga en EFECTIVO (nunca negativo)
  function efectivoMixto() {
    const otros = Object.values(pagosMixtos()).reduce((a, b) => a + b, 0);
    return Math.max(totalVenta() - otros, 0);
  }
  // Pinta "En efectivo: $15.000" y el cambio
  function actualizarMixto() {
    const otros = Object.values(pagosMixtos()).reduce((a, b) => a + b, 0);
    const efectivo = efectivoMixto();
    $('mixto-efectivo').textContent = otros > totalVenta() + 0.5
      ? 'Pasa el total por ' + peso(otros - totalVenta()) : peso(efectivo);
    const recibido = parseFloat($('mixto-recibido').value);
    const cambio = isNaN(recibido) ? 0 : recibido - efectivo;
    $('mixto-cambio').textContent = cambio >= 0 ? peso(cambio) : 'Falta ' + peso(-cambio);
  }
  document.querySelectorAll('.mixto-monto').forEach((i) => i.addEventListener('input', actualizarMixto));
  $('mixto-recibido').addEventListener('input', actualizarMixto);

  function actualizarCambio() {
    const recibido = parseFloat($('pago-recibido').value);
    const cambio = isNaN(recibido) ? 0 : recibido - totalVenta();
    $('pago-cambio').textContent = cambio >= 0 ? peso(cambio) : 'Falta ' + peso(-cambio);
  }

  async function confirmarVenta() {
    if (cobrando) return;
    const errorBox = $('pago-error');
    errorBox.style.display = 'none';
    if (formaPago === 'credito' && !clienteCredito) {
      errorBox.textContent = 'Escoge el cliente al que se le fía.';
      errorBox.style.display = 'block';
      return;
    }
    // Efectivo: si escribió menos que el total, se avisa y NO se registra (vacío = pago exacto)
    if (formaPago === 'efectivo' && $('pago-recibido').value !== '' &&
        parseFloat($('pago-recibido').value) + 0.001 < totalVenta()) {
      errorBox.textContent = 'El efectivo recibido no alcanza: faltan ' +
        peso(totalVenta() - parseFloat($('pago-recibido').value)) + '. (Vacío = pago exacto.)';
      errorBox.style.display = 'block';
      $('pago-recibido').focus();
      $('pago-recibido').select();
      return;
    }
    // Pago mixto: revisar antes de mandar (el servidor revisa lo mismo, por si acaso)
    if (formaPago === 'mixto') {
      const pagos = pagosMixtos();
      const otros = Object.values(pagos).reduce((a, b) => a + b, 0);
      const partes = Object.keys(pagos).length + (efectivoMixto() >= 0.5 ? 1 : 0);
      let problema = '';
      if (otros > totalVenta() + 0.5) problema = 'Lo de las cuentas o la tarjeta pasa el total de la venta.';
      else if (partes < 2) problema = 'Para pago mixto escribe cuánto entra por las cuentas o con tarjeta (el resto va en efectivo).';
      else if ($('mixto-recibido').value && parseFloat($('mixto-recibido').value) + 0.001 < efectivoMixto())
        problema = 'El efectivo recibido no alcanza para la parte en efectivo.';
      if (problema) { errorBox.textContent = problema; errorBox.style.display = 'block'; return; }
    }

    const datos = new FormData();
    datos.append('_csrf', csrf());
    // Por cada producto mandamos solo lo necesario. El precio normal NO se manda:
    // lo pone el servidor. Solo si el cajero lo cambió viajan precio_nuevo y motivo_precio.
    datos.append('carrito', JSON.stringify(carrito.map((i) => {
      // Venta libre: aquí SÍ viaja el precio, porque no hay uno guardado
      if (i.libre) {
        return { libre: 1, descripcion: i.nombre, precio: i.precio, cantidad: i.cantidad,
                 descuento_pct: i.descuento_pct, iva_tarifa: i.iva_tarifa,
                 costo: i.costo === '' || i.costo == null ? null : i.costo,
                 venta_rapida_id: i.venta_rapida_id || null };   // versión 1.1.13 (para el reporte)
      }
      const linea = { producto_id: i.producto_id, presentacion_id: i.presentacion_id || 0,
                      cantidad: i.cantidad, descuento_pct: i.descuento_pct };
      if (cambioDePrecio(i)) {
        linea.precio_nuevo = i.precio;
        linea.motivo_precio = i.motivo_precio;
      }
      return linea;
    })));
    datos.append('forma_pago', formaPago);
    if (formaPago === 'efectivo') datos.append('monto_recibido', $('pago-recibido').value);
    if (formaPago === 'mixto') {
      datos.append('pagos', JSON.stringify(pagosMixtos()));       // { nequi: 20000 }
      datos.append('monto_recibido', $('mixto-recibido').value);  // billetes para la parte en efectivo
    }
    datos.append('cliente_nombre', cliente.nombre);
    datos.append('cliente_documento', cliente.documento);
    datos.append('observaciones', nota);
    if (formaPago === 'credito') datos.append('cliente_id', clienteCredito.id);
    // Si esta venta salió de una cotización, queda marcada como vendida
    if (ventas[activa].cotizacion_id) datos.append('cotizacion_id', ventas[activa].cotizacion_id);

    cobrando = true;
    $('pago-confirmar').disabled = true;
    try {
      const resp = await fetch(URL.cobrar, { method: 'POST', body: datos, credentials: 'same-origin' });
      const json = await resp.json();
      if (!json.ok) {
        errorBox.textContent = json.error || 'No se pudo registrar la venta.';
        errorBox.style.display = 'block';
        buscar(false);
        return;
      }
      $('exito-consecutivo').textContent = json.consecutivo + ' · ' + peso(json.total);
      $('exito-cambio').textContent = peso(json.cambio);
      $('exito-cambio-linea').style.display = json.cambio > 0 ? '' : 'none';
      $('exito-comprobante').href = json.url_comprobante;
      // Tirilla DIRECTA: el botón «Imprimir tirilla» la manda a la impresora del mostrador
      ventaRecienCobrada = json.venta_id;
      if ($('exito-imprimir')) $('exito-imprimir').style.display = tirillaDirecta() ? '' : 'none';
      // Cajón monedero: se abre solo según Configuración (sin imprimir nada)
      const modoCajon = $('cfg-cajon') ? $('cfg-cajon').value : 'no';
      // Con pago mixto también hay billetes si una parte fue en efectivo
      const huboEfectivo = formaPago === 'efectivo' || (formaPago === 'mixto' && efectivoMixto() >= 0.5);
      if (modoCajon === 'siempre' || (modoCajon === 'efectivo' && huboEfectivo)) abrirCajon('cobro');
      $('pago-form').style.display = 'none';
      $('pago-exito').style.display = '';
      exitoDesde = performance.now();       // (Enter = nueva venta, pero medio segundo después)
      $('exito-nueva').focus();
      limpiarCarrito();   // cierra la venta cobrada (si hay otras abiertas, pasa a la siguiente)
      pintarCarrito();
      buscar(false);
    } catch (e) {
      errorBox.textContent = 'Error de conexión: ' + e.message;
      errorBox.style.display = 'block';
    } finally {
      cobrando = false;
      $('pago-confirmar').disabled = false;
    }
  }

  // ---- Tirilla DIRECTA (app/tirilla_directa.py) ----
  // En vez de abrir la página del comprobante e imprimirla con el navegador,
  // se le pide al programa que la mande a la impresora del PC principal.
  // Así, aunque se venda desde el portátil, sale por la impresora del mostrador.
  let ventaRecienCobrada = null;
  function tirillaDirecta() { return $('cfg-tirilla') && $('cfg-tirilla').value === 'directa'; }

  async function imprimirTirilla(ventaId) {
    const url = $('url-api-imprimir-tirilla') && $('url-api-imprimir-tirilla').value;
    if (!url || !ventaId) return;
    const datos = new FormData();
    datos.append('_csrf', csrf());
    datos.append('venta_id', ventaId);
    try {
      const resp = await fetch(url, { method: 'POST', body: datos, credentials: 'same-origin' });
      const json = await resp.json();
      aviso(json.ok ? 'Tirilla enviada a la impresora.' : 'Tirilla: ' + (json.error || 'no se pudo imprimir.'));
    } catch (e) {
      aviso('Tirilla: error de conexión.');
    }
  }
  if ($('exito-imprimir')) $('exito-imprimir').addEventListener('click', () => imprimirTirilla(ventaRecienCobrada));

  // Abre el cajón monedero sin imprimir (el servidor le habla a la impresora: app/cajon.py)
  async function abrirCajon(motivo) {
    const url = $('url-api-abrir-cajon') && $('url-api-abrir-cajon').value;
    if (!url) return;
    const datos = new FormData();
    datos.append('_csrf', csrf());
    datos.append('motivo', motivo);
    try {
      const resp = await fetch(url, { method: 'POST', body: datos, credentials: 'same-origin' });
      const json = await resp.json();
      // El programa NO puede saber si el cajón se abrió de verdad: solo sabe que
      // la orden llegó a la impresora. Por eso dice a cuál le llegó (si es otra
      // impresora, hay que corregir el nombre en Configuración).
      if (!json.ok) aviso('Cajón: ' + (json.error || 'no se pudo abrir.'));
      else if (motivo === 'manual') aviso('Orden de abrir enviada a «' + (json.impresora || 'la impresora') + '».');
    } catch (e) {
      aviso('Cajón: error de conexión.');
    }
  }

  btnPago.addEventListener('click', abrirPago);
  $('pago-cancelar').addEventListener('click', cerrarPago);
  $('pago-confirmar').addEventListener('click', confirmarVenta);
  $('exito-nueva').addEventListener('click', cerrarPagoYEmpezarOtra);
  $('pago-recibido').addEventListener('input', () => {
    // Si escriben el valor a mano, la cuenta de billetes ya no aplica
    billetes = [];
    pintarBilletes();
    actualizarCambio();
  });
  document.querySelectorAll('.pos-pago-metodo').forEach((b) => {
    b.addEventListener('click', () => elegirForma(b.dataset.forma));
  });
  // BILLETES QUE SE SUMAN (versión 1.1.21, pedido de Fernando)
  // Antes cada botón REEMPLAZABA lo escrito; ahora SUMA: dos toques a «+$20.000» = $40.000.
  // "billetes" guarda cada billete tocado, para mostrar la cuenta: «20.000 + 20.000 = 40.000».
  //   Exacto → el total de la venta (y borra la cuenta)
  //   Borrar → vacío otra vez (vacío + Enter sigue siendo «pago exacto»)
  function pintarBilletes() {
    const caja = $('pago-billetes');
    if (!caja) return;
    caja.hidden = billetes.length < 2;            // con un solo billete no hace falta la cuenta
    caja.textContent = billetes.map((b) => peso(b)).join(' + ') + ' = ' +
      peso(billetes.reduce((suma, b) => suma + b, 0));
  }
  $('pago-rapidos').addEventListener('click', (e) => {
    const monto = e.target.dataset.monto;
    if (!monto) return;
    const input = $('pago-recibido');
    if (monto === 'exacto') {
      input.value = totalVenta();
      billetes = [];
    } else if (monto === 'borrar') {
      input.value = '';
      billetes = [];
    } else {
      // Si había algo escrito a mano (o «Exacto»), se suma encima de eso
      const actual = parseFloat(input.value) || 0;
      if (!billetes.length && actual) billetes.push(actual);
      billetes.push(+monto);
      input.value = actual + (+monto);
    }
    pintarBilletes();
    actualizarCambio();
    input.focus();                       // para seguir con Enter (cobrar con el teclado)
  });

  // ---------------------------------------------------------------
  // 7d. COBRAR TODO CON EL TECLADO (versión 1.1.17, pedido de Fernando)
  // ---------------------------------------------------------------
  // La idea: vender sin tocar el mouse.
  //   Enter            → abre "Cobrar venta" (con productos en el carrito)
  //   una LETRA        → escoge la forma de pago: E efectivo, N Nequi, D Davivienda,
  //                      P Daviplata, T tarjeta, C crédito, M mixto (la letra se ve
  //                      subrayada en cada botón). Flechas ← → también la cambian.
  //   escribir el valor y Enter → la venta queda registrada.
  //                      Efectivo VACÍO + Enter = pago exacto (el programa ya lo
  //                      entendía así: ver pos_ventas.api_cobrar).
  //   Esc              → cancela el cobro y vuelve al carrito (no se pierde nada).
  //   En "Venta registrada": Enter → nueva venta, con el cursor listo para escanear.
  //     Ese Enter solo funciona medio segundo DESPUÉS de que aparece la pantalla, para
  //     que el mismo Enter que registró la venta no se salte la pantalla del cambio.
  const TECLAS_PREFERIDAS = { efectivo: 'e', nequi: 'n', davivienda: 'd', daviplata: 'p',
                              tarjeta: 't', credito: 'c', mixto: 'm' };
  const teclaForma = {};              // 'e' → 'efectivo', 'n' → 'nequi'...
  // Cada botón recibe su letra. Las cuentas nuevas (Configuración → Formas de pago) toman
  // la primera letra de su nombre que nadie más esté usando (ej. Bancolombia → B).
  function asignarTeclas() {
    const botones = Array.from(document.querySelectorAll('.pos-pago-metodo'));
    Object.keys(teclaForma).forEach((k) => delete teclaForma[k]);
    const libre = (l) => l && /[a-zñ]/.test(l) && !teclaForma[l];
    botones.forEach((b) => {                                   // primero las de siempre
      const t = TECLAS_PREFERIDAS[b.dataset.forma];
      if (libre(t)) teclaForma[t] = b.dataset.forma;
    });
    botones.forEach((b) => {                                   // luego las demás
      if (Object.values(teclaForma).includes(b.dataset.forma)) return;
      const nombre = b.textContent.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const letra = Array.from(nombre).find(libre);
      if (letra) teclaForma[letra] = b.dataset.forma;
    });
    // Subrayar la letra en el texto del botón (la primera vez que aparece)
    botones.forEach((b) => {
      const letra = Object.keys(teclaForma).find((l) => teclaForma[l] === b.dataset.forma);
      b.dataset.tecla = letra || '';
      if (!letra) return;
      b.title = 'Tecla ' + letra.toUpperCase();
      // El texto es el último pedazo del botón (después del ícono)
      const nodo = Array.from(b.childNodes).reverse().find((n) => n.nodeType === 3 && n.textContent.trim());
      if (!nodo) return;
      const texto = nodo.textContent;
      const sinTilde = texto.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const i = sinTilde.indexOf(letra);
      if (i < 0) return;
      const u = document.createElement('u');
      u.textContent = texto.charAt(i);
      nodo.replaceWith(document.createTextNode(texto.slice(0, i)), u, document.createTextNode(texto.slice(i + 1)));
    });
  }
  asignarTeclas();

  let exitoDesde = 0;                 // cuándo apareció "Venta registrada"
  function moverForma(paso) {
    const formas = Array.from(document.querySelectorAll('.pos-pago-metodo')).map((b) => b.dataset.forma);
    const i = formas.indexOf(formaPago);
    elegirForma(formas[(i + paso + formas.length) % formas.length]);
    enfocarSegunForma();
  }
  // Después de escoger con el teclado: efectivo → la casilla del valor; las cuentas y la
  // tarjeta → el botón Confirmar (Enter registra de una vez). Mixto y crédito ponen su cursor solos.
  function enfocarSegunForma() {
    if (formaPago === 'efectivo') $('pago-recibido').focus();
    else if (formaPago !== 'mixto' && formaPago !== 'credito') $('pago-confirmar').focus();
  }
  document.addEventListener('keydown', (e) => {
    if (modalPago.classList.contains('modal-oculto')) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const enExito = $('pago-exito').style.display !== 'none';
    // ---- Pantalla "Venta registrada" ----
    if (enExito) {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (performance.now() - exitoDesde < 500) return;    // el Enter que registró la venta
        cerrarPagoYEmpezarOtra();                             // = nueva venta: barra limpia y cursor en ella
      }
      return;
    }
    // ---- Pantalla "Cobrar venta" ----
    const enBuscadorCliente = e.target && e.target.id === 'credito-buscar';
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      cerrarPago();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopImmediatePropagation();
      // En el buscador de clientes (crédito), Enter escoge el primero de la lista
      if (enBuscadorCliente && !clienteCredito && ultimosClientes.length) {
        clienteCredito = ultimosClientes[0];
        pintarClienteCredito();
        $('pago-confirmar').focus();
        return;
      }
      if (e.repeat) return;                                   // tecla sostenida: no cobrar dos veces
      confirmarVenta();
      return;
    }
    if (enBuscadorCliente) return;                            // ahí las letras son para escribir el nombre
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      moverForma(e.key === 'ArrowRight' ? 1 : -1);
      return;
    }
    const letra = e.key.length === 1 ? e.key.toLowerCase() : '';
    if (teclaForma[letra]) {
      e.preventDefault();
      elegirForma(teclaForma[letra]);
      enfocarSegunForma();
      return;
    }
    // Un número con el cursor fuera de la casilla (ej. después de escoger Efectivo con el
    // mouse): se escribe en "Efectivo recibido"
    if (/^[0-9]$/.test(e.key) && formaPago === 'efectivo' && document.activeElement !== $('pago-recibido')) {
      $('pago-recibido').focus();
    }
  }, true);

  // ---------------------------------------------------------------
  // 8. CLIENTE, NOTA, MENÚ LATERAL Y GASTO
  // ---------------------------------------------------------------
  // Ventanas propias (window.pedirDatos, en static/js/ui.js) en vez de
  // prompt(): se ven como el resto del programa y piden todo de una vez.
  async function pedirCliente() {
    const datos = await window.pedirDatos({
      titulo: 'Cliente de esta venta',
      texto: 'Déjalo vacío para "Consumidor final".',
      campos: [
        { nombre: 'nombre', etiqueta: 'Nombre', valor: cliente.nombre, placeholder: 'Consumidor final', maximo: 120 },
        { nombre: 'documento', etiqueta: 'Documento (opcional)', valor: cliente.documento, placeholder: 'Cédula o NIT', maximo: 30 },
      ],
    });
    if (datos === null) return;           // canceló: no cambia nada
    cliente = { nombre: datos.nombre, documento: datos.documento };
    guardarCarrito();                     // queda guardado aunque se vaya la luz
    aviso(cliente.nombre ? 'Cliente: ' + cliente.nombre : 'Consumidor final');
  }
  async function pedirNota() {
    const datos = await window.pedirDatos({
      titulo: 'Nota de la venta',
      campos: [{ nombre: 'nota', etiqueta: 'Nota', tipo: 'area', valor: nota, maximo: 300,
                 placeholder: 'Ej: domicilio a la calle 5' }],
    });
    if (datos === null) return;
    nota = datos.nota;
    guardarCarrito();
    aviso(nota ? 'Nota guardada' : 'Nota borrada');
  }
  // ---------------------------------------------------------------
  // VENTA LIBRE Y VENTAS RÁPIDAS
  // ---------------------------------------------------------------
  // VENTA LIBRE: vender algo que no está en el inventario (una inyectología,
  // una toma de presión, una fotocopia...). Entra al carrito como una línea
  // más, pero al cobrar no descuenta nada del inventario.
  //
  // VENTAS RÁPIDAS (versión 1.1.13, app/ventas_rapidas.py): las ventas libres de
  // siempre (Fotocopia, Dulcería, Inyectología...) guardadas con su nombre, IVA y,
  // si tienen, su precio. Al darle «+ Venta libre» salen como BOTONES; también
  // salen en el buscador. Si no tienen precio fijo, se pregunta el valor.
  // La lista (ventasRapidas) se lee al principio del archivo, junto a URL.

  // Ventas rápidas que coinciden con lo escrito en el buscador (todas las palabras)
  function rapidasQueCoinciden(texto) {
    const palabras = plano(texto).split(/\s+/).filter(Boolean);
    if (!palabras.length || plano(texto).trim().length < 2) return [];
    return ventasRapidas.filter((v) => palabras.every((p) => plano(v.nombre).includes(p)));
  }

  // Agrega una venta rápida al carrito. Sin precio fijo → pregunta el valor.
  async function agregarVentaRapida(vr) {
    let precio = vr.precio;
    let cantidad = 1;
    if (!(precio > 0)) {
      const datos = await window.pedirDatos({
        titulo: vr.nombre,
        texto: 'Escriba cuánto vale (cada una, con IVA).',
        campos: [
          { nombre: 'precio', etiqueta: 'Valor', tipo: 'numero', obligatorio: true, mayorQue: 0, placeholder: 'Ej: 1500' },
          { nombre: 'cantidad', etiqueta: 'Cantidad', tipo: 'numero', valor: '1', mayorQue: 0 },
        ],
        textoAceptar: 'Agregar al carrito',
      });
      if (datos === null) return;
      precio = datos.precio;
      cantidad = datos.cantidad === '' ? 1 : datos.cantidad;
    }
    // Si ya está en el carrito con el MISMO precio, se suma a esa línea
    const pos = carrito.findIndex((i) => i.libre && i.venta_rapida_id === vr.id && i.precio === precio);
    if (pos >= 0) {
      carrito[pos].cantidad = +(carrito[pos].cantidad + cantidad).toFixed(4);
      seleccionar(pos);
    } else {
      carrito.push(lineaLibre({ descripcion: vr.nombre, precio: precio, cantidad: cantidad,
                                iva: vr.iva_tarifa, costo: vr.costo, venta_rapida_id: vr.id }));
      seleccionar(carrito.length - 1);
    }
    quedarseEnElCarrito();
    pintarCarrito();
    aviso('Agregado: ' + vr.nombre);
  }

  // Una línea de venta libre para el carrito (la misma forma de siempre)
  function lineaLibre(d) {
    const tarifa = Number(d.iva) || 0;
    return {
      libre: true,                         // así se reconoce en todo el código
      venta_rapida_id: d.venta_rapida_id || null,
      producto_id: null, presentacion_id: 0, presentacion: '', factor: 1, stock_base: 0,
      nombre: d.descripcion,
      precio: d.precio,
      precio_original: null,               // no hay precio "normal" con qué comparar
      cantidad: d.cantidad === '' || d.cantidad == null ? 1 : d.cantidad,
      descuento_pct: 0,
      iva_tipo: tarifa > 0 ? 'gravado' : 'excluido',
      iva_tarifa: tarifa,
      costo: d.costo == null ? '' : d.costo,
    };
  }

  // Ventana con un BOTÓN por cada venta rápida. Devuelve la elegida, 'otra'
  // (escribir una venta libre a mano) o null (cerró la ventana).
  // Teclas: 1 a 9 = el botón con ese número; Esc = cerrar.
  function escogerVentaRapida() {
    return new Promise((resolver) => {
      const fondo = document.createElement('div');
      fondo.className = 'modal-fondo-ui';
      fondo.id = 'modal-ventas-rapidas';         // empieza por "modal-": el POS no usa el teclado
      const caja = document.createElement('div');
      caja.className = 'modal-caja modal-ui vr-escoger';
      const urlAdmin = ($('url-ventas-rapidas') || {}).value;
      caja.innerHTML =
        '<h2>Venta libre</h2>' +
        '<p class="modal-ui-texto">Toque lo que va a vender (no sale del inventario).</p>' +
        '<div class="vr-botones">' + ventasRapidas.map((v, i) =>
          '<button type="button" class="vr-boton" data-i="' + i + '">' +
            (i < 9 ? '<kbd>' + (i + 1) + '</kbd>' : '') +
            '<strong>' + esc(v.nombre) + '</strong>' +
            '<small>' + (v.precio > 0 ? peso(v.precio) : 'escribir valor') + '</small></button>').join('') +
        '</div>' +
        '<div class="modal-acciones">' +
          (urlAdmin ? '<a class="boton secundario" href="' + esc(urlAdmin) + '" target="_blank">⚙ Administrar</a>' : '') +
          '<button type="button" class="boton secundario" data-accion="cerrar">Cancelar</button>' +
          '<button type="button" class="boton" data-accion="otra">✏️ Otra cosa (escribir)</button>' +
        '</div>';
      fondo.appendChild(caja);
      document.body.appendChild(fondo);

      function terminar(resultado) {
        document.removeEventListener('keydown', teclas, true);
        fondo.remove();
        resolver(resultado);
      }
      function teclas(e) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); terminar(null); return; }
        if (/^[1-9]$/.test(e.key) && ventasRapidas[+e.key - 1]) {
          e.preventDefault(); e.stopPropagation(); terminar(ventasRapidas[+e.key - 1]);
        }
      }
      document.addEventListener('keydown', teclas, true);
      fondo.addEventListener('click', (e) => {
        if (e.target === fondo) { terminar(null); return; }
        const boton = e.target.closest('.vr-boton');
        if (boton) { terminar(ventasRapidas[+boton.dataset.i]); return; }
        const accion = e.target.closest('[data-accion]');
        if (accion) terminar(accion.dataset.accion === 'otra' ? 'otra' : null);
      });
      const primero = caja.querySelector('.vr-boton') || caja.querySelector('[data-accion="otra"]');
      if (primero) primero.focus();
    });
  }

  // «+ Venta libre»: primero los botones de las ventas rápidas (si hay)
  async function pedirVentaLibre() {
    if (ventasRapidas.length) {
      const elegida = await escogerVentaRapida();
      if (elegida === null) return;
      if (elegida !== 'otra') { await agregarVentaRapida(elegida); return; }
    }
    await escribirVentaLibre();
  }

  // La venta libre escrita a mano (como siempre), con la opción de GUARDARLA
  // como venta rápida para que la próxima vez salga como botón.
  async function escribirVentaLibre() {
    const datos = await window.pedirDatos({
      titulo: 'Venta libre',
      texto: 'Para cobrar algo que no está en el inventario (ej: inyectología, fotocopia, dulcería).',
      campos: [
        { nombre: 'descripcion', etiqueta: '¿Qué se vende?', minimo: 3, maximo: 80,
          placeholder: 'Ej: Inyectología' },
        { nombre: 'precio', etiqueta: 'Precio de cada uno (con IVA)', tipo: 'numero',
          obligatorio: true, mayorQue: 0, placeholder: 'Ej: 5000' },
        { nombre: 'cantidad', etiqueta: 'Cantidad', tipo: 'numero', valor: '1', mayorQue: 0 },
        { nombre: 'iva', etiqueta: 'IVA', tipo: 'opciones', opciones: [
          { valor: '0', texto: 'Sin IVA (excluido o exento)' },
          { valor: '19', texto: 'IVA 19 %' },
          { valor: '5', texto: 'IVA 5 %' },
        ] },
        { nombre: 'costo', etiqueta: 'Costo de cada uno (opcional)', tipo: 'numero', minimoNumero: 0,
          ayuda: 'Lo que le cuesta a la droguería (jeringa, algodón...). Sirve para calcular la ganancia.' },
        // Versión 1.1.13: guardarla para que la próxima vez sea un botón
        { nombre: 'guardar', etiqueta: '¿Guardar para la próxima vez?', tipo: 'opciones', opciones: [
          { valor: '', texto: 'No, solo esta vez' },
          { valor: 'fijo', texto: 'Sí, con este precio (precio fijo)' },
          { valor: 'libre', texto: 'Sí, sin precio (preguntar el valor cada vez)' },
        ], ayuda: 'Queda como botón en «+ Venta libre» y sale en el buscador.' },
      ],
      textoAceptar: 'Agregar al carrito',
    });
    if (datos === null) return;
    let ventaRapidaId = null;
    if (datos.guardar) ventaRapidaId = await guardarVentaRapida(datos);
    carrito.push(lineaLibre({ descripcion: datos.descripcion, precio: datos.precio, cantidad: datos.cantidad,
                              iva: datos.iva, costo: datos.costo, venta_rapida_id: ventaRapidaId }));
    seleccionar(carrito.length - 1);
    pintarCarrito();
    // Si se guardó, el aviso de "Guardada..." ya salió (no se ponen dos avisos encima)
    if (!ventaRapidaId) aviso('Agregado: ' + datos.descripcion);
  }

  // Crea la venta rápida en el servidor y la agrega a la lista de botones.
  // Devuelve su número (id), o null si no se pudo (la venta sigue igual).
  async function guardarVentaRapida(datos) {
    const url = ($('url-api-venta-rapida') || {}).value;
    if (!url) return null;
    const fd = new FormData();
    fd.append('_csrf', csrf());
    fd.append('nombre', datos.descripcion);
    fd.append('precio', datos.guardar === 'fijo' ? datos.precio : '');
    fd.append('iva_tarifa', datos.iva || '0');
    fd.append('costo', datos.costo === '' || datos.costo == null ? '' : datos.costo);
    try {
      const resp = await fetch(url, { method: 'POST', body: fd, credentials: 'same-origin' });
      const json = await resp.json();
      if (!json.ok) { aviso('No se guardó para la próxima vez: ' + (json.error || '')); return null; }
      const vr = json.venta_rapida;
      if (!ventasRapidas.some((v) => v.id === vr.id)) {
        ventasRapidas.push(vr);
        ventasRapidas.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
      }
      aviso('Agregado: ' + vr.nombre + (json.ya_existia ? ' (ya estaba guardada)' : ' · guardada: la próxima vez sale como botón'));
      return vr.id;
    } catch (e) {
      aviso('No se guardó para la próxima vez: ' + e.message);
      return null;
    }
  }
  $('btn-venta-libre').addEventListener('click', pedirVentaLibre);

  // OTRO INGRESO: plata que entra y NO es una venta (comisión de recargas,
  // arriendo, reciclaje...). Si es en efectivo, entra a esta caja.
  async function pedirOtroIngreso() {
    let categorias = [];
    try { categorias = JSON.parse($('categorias-ingreso').textContent || '[]'); } catch (e) { /* vacío */ }
    if (!categorias.length) {
      aviso('No hay categorías de ingreso. Créalas en Administración → Catálogos.');
      return;
    }
    const datos = await window.pedirDatos({
      titulo: 'Otro ingreso',
      texto: 'Plata que entra y NO es una venta: comisión de recargas, arriendo, reciclaje…',
      campos: [
        { nombre: 'categoria_id', etiqueta: 'Categoría', tipo: 'opciones',
          opciones: categorias.map((c) => ({ valor: String(c.id), texto: c.nombre })) },
        { nombre: 'descripcion', etiqueta: 'Descripción', minimo: 3, maximo: 200,
          placeholder: 'Ej: comisión recargas de la semana' },
        { nombre: 'monto', etiqueta: 'Monto', tipo: 'numero', obligatorio: true, mayorQue: 0 },
        { nombre: 'forma_pago', etiqueta: 'Cómo llegó la plata', tipo: 'opciones', opciones: [
          { valor: 'efectivo', texto: 'Efectivo (entra a esta caja)' },
          ...CUENTAS,
          { valor: 'transferencia', texto: 'Transferencia' },
        ] },
      ],
      textoAceptar: 'Registrar ingreso',
    });
    if (datos === null) return;
    const form = new FormData();
    form.append('_csrf', csrf());
    for (const clave in datos) form.append(clave, datos[clave]);
    try {
      const resp = await fetch($('url-api-otro-ingreso').value,
        { method: 'POST', body: form, credentials: 'same-origin' });
      const json = await resp.json();
      if (!json.ok) { window.avisar(json.error || 'No se pudo registrar.', 'error'); return; }
      window.avisar('Ingreso registrado: ' + datos.descripcion + ' · ' + peso(datos.monto), 'ok');
    } catch (e) {
      window.avisar('Error de conexión: ' + e.message, 'error');
    }
  }
  // ABONO DE CARTERA: un cliente paga (todo o parte) de lo que debe.
  async function pedirAbono() {
    let deudores = [];
    try {
      const resp = await fetch($('url-api-clientes').value + '?con_saldo=1', { credentials: 'same-origin' });
      deudores = (await resp.json()).clientes || [];
    } catch (e) { /* sin conexión: la lista queda vacía */ }
    if (!deudores.length) { aviso('Ningún cliente debe nada en este momento.'); return; }
    const datos = await window.pedirDatos({
      titulo: 'Abono de cartera',
      texto: 'El cliente paga todo o una parte de lo que debe. Los abonos pagan primero las ventas más viejas.',
      campos: [
        { nombre: 'cliente_id', etiqueta: 'Cliente', tipo: 'opciones',
          opciones: deudores.map((c) => ({ valor: String(c.id), texto: c.nombre + ' — debe ' + peso(c.saldo) })) },
        { nombre: 'monto', etiqueta: 'Monto del abono', tipo: 'numero', obligatorio: true, mayorQue: 0 },
        { nombre: 'forma_pago', etiqueta: 'Cómo pagó', tipo: 'opciones', opciones: [
          { valor: 'efectivo', texto: 'Efectivo (entra a esta caja)' },
          ...CUENTAS,
          { valor: 'transferencia', texto: 'Transferencia' },
          { valor: 'tarjeta', texto: 'Tarjeta' },
        ] },
        { nombre: 'observaciones', etiqueta: 'Observaciones (opcional)', maximo: 200 },
      ],
      textoAceptar: 'Registrar abono',
    });
    if (datos === null) return;
    const form = new FormData();
    form.append('_csrf', csrf());
    for (const clave in datos) form.append(clave, datos[clave]);
    try {
      const resp = await fetch($('url-api-abono').value, { method: 'POST', body: form, credentials: 'same-origin' });
      const json = await resp.json();
      if (!json.ok) { window.avisar(json.error || 'No se pudo registrar el abono.', 'error'); return; }
      const imprimir = await window.confirmar(
        'Abono ' + json.numero + ' registrado. Saldo pendiente: ' + peso(json.saldo) + '. ¿Imprimir el recibo?',
        { titulo: 'Abono registrado', icono: '✅', tipo: 'info', textoAceptar: 'Imprimir recibo', textoCancelar: 'No' });
      if (imprimir) window.open(json.url_recibo, '_blank');
    } catch (e) {
      window.avisar('Error de conexión: ' + e.message, 'error');
    }
  }

  // Para que el botón de la ventana "Ingreso de efectivo" (pos.js) la pueda abrir
  window.pedirOtroIngreso = pedirOtroIngreso;

  // MOVIMIENTO DE PLATA (versión 1.1.14, pedido de Fernando): un solo botón en vez de
  // cuatro. Primero pregunta si ENTRA o SALE plata y después PARA QUÉ. Lo importante
  // es la segunda pregunta: decide si la plata cuenta en las utilidades o solo se mueve.
  //   Entra → Otro ingreso (sí es ganancia) | Solo entra efectivo (base, cambio: no es ganancia)
  //   Sale  → Gasto (se resta de las utilidades) | Me la llevo yo (retiro del dueño)
  //           | La paso a otro lado (caja menor o consignar: traslado)
  // Si sale plata y no se registra, al cerrar la caja queda como «Faltante de caja».
  async function elegirMovimiento() {
    const sentido = await window.escogerOpcion({
      titulo: 'Movimiento de plata',
      texto: '¿Entra o sale plata de la droguería?',
      opciones: [
        { valor: 'entra', icono: '⬇️', titulo: 'Entra plata', detalle: 'Recargas, arriendo, base, cambio de billetes…' },
        { valor: 'sale', icono: '⬆️', titulo: 'Sale plata', detalle: 'Gastos, plata que usted se lleva, consignar, pasar a caja menor…' },
      ],
    });
    if (sentido === null) return;
    if (sentido === 'entra') {
      const cual = await window.escogerOpcion({
        titulo: 'Entra plata',
        texto: '¿Es plata que ganó la droguería?',
        opciones: [
          { valor: 'ingreso', icono: '💰', titulo: 'Otro ingreso: sí es ganancia',
            detalle: 'Comisión de recargas, arriendo, reciclaje… Se suma en las utilidades.' },
          { valor: 'efectivo', icono: '💵', titulo: 'Solo entra efectivo a la caja',
            detalle: 'Base, cambio de billetes, plata que se trae de la caja menor o que usted pone. No es ganancia.' },
        ],
      });
      if (cual === 'ingreso') pedirOtroIngreso();
      else if (cual === 'efectivo' && window.abrirMovimiento) window.abrirMovimiento('ingreso', 'entra');
      return;
    }
    const cual = await window.escogerOpcion({
      titulo: 'Sale plata',
      texto: '¿Para qué sale la plata?',
      opciones: [
        { valor: 'gasto', icono: '🧾', titulo: 'Un gasto de la droguería',
          detalle: 'Servicios, aseo, domicilio, papelería… Se resta de las utilidades.' },
        { valor: 'dueno', icono: '👤', titulo: 'Me la llevo yo (plata personal)',
          detalle: 'Queda como retiro del dueño: no es gasto. Utilidades lo muestra aparte.' },
        { valor: 'traslado', icono: '🔁', titulo: 'La paso a otro lado',
          detalle: 'A la caja menor o a consignar en Nequi, Davivienda o Daviplata. No es gasto.' },
      ],
    });
    if (cual === 'gasto') abrirModalGasto();
    else if (cual && window.abrirMovimiento) window.abrirMovimiento('salida', cual);
  }
  $('btn-cliente').addEventListener('click', pedirCliente);
  $('btn-nota').addEventListener('click', pedirNota);

  // ----- Modal de gasto -----
  const modalGasto = $('modal-gasto');
  const formGasto = $('form-gasto');
  const gastoError = $('gasto-error');
  const gastoFormaPago = $('gasto-forma-pago');
  const gastoOrigenWrap = $('gasto-origen-wrap');

  function abrirModalGasto() {
    if (!modalGasto) return;
    formGasto.reset();
    gastoError.style.display = 'none';
    gastoOrigenWrap.style.display = '';
    modalGasto.classList.remove('modal-oculto');
    setTimeout(() => {
      const primero = formGasto.querySelector('select');
      if (primero) primero.focus();
    }, 50);
  }

  function cerrarModalGasto() {
    if (modalGasto) modalGasto.classList.add('modal-oculto');
  }

  if (gastoFormaPago) {
    gastoFormaPago.addEventListener('change', function () {
      const esEfectivo = gastoFormaPago.value === 'efectivo';
      gastoOrigenWrap.style.display = esEfectivo ? '' : 'none';
    });
  }

  if ($('gasto-cancelar')) {
    $('gasto-cancelar').addEventListener('click', cerrarModalGasto);
  }
  if (modalGasto) {
    modalGasto.addEventListener('click', (e) => {
      if (e.target === modalGasto) cerrarModalGasto();
    });
  }

  if ($('gasto-guardar')) {
    $('gasto-guardar').addEventListener('click', async function () {
      const datos = new FormData(formGasto);
      datos.append('_csrf', csrf());
      // Si la forma no es efectivo, forzamos origen="ninguna"
      if (gastoFormaPago.value !== 'efectivo') {
        datos.set('origen', 'ninguna');
      }
      gastoError.style.display = 'none';
      try {
        const resp = await fetch(URL.gasto, { method: 'POST', body: datos, credentials: 'same-origin' });
        const json = await resp.json();
        if (!json.ok) {
          gastoError.textContent = json.error || 'No se pudo guardar.';
          gastoError.style.display = 'block';
          return;
        }
        cerrarModalGasto();
        aviso('Gasto registrado.');
      } catch (e) {
        gastoError.textContent = 'Error: ' + e.message;
        gastoError.style.display = 'block';
      }
    });
  }

  document.querySelectorAll('.pos-drawer-item').forEach((b) => {
    b.addEventListener('click', () => {
      const accion = b.dataset.accion;
      const cerrar = () => { const d = $('pos-drawer'); if (d) d.setAttribute('hidden', ''); };
      if (accion === 'ultimas-ventas') window.location.href = URL.ventas;
      else if (accion === 'reimprimir') {
        // Directa: sale por la impresora del mostrador; si no, se abre la página para imprimir
        if (tirillaDirecta()) { cerrar(); imprimirTirilla('ultima'); }
        else window.open(URL.ultima, '_blank');
      }
      else if (accion === 'abrir-cajon') { cerrar(); abrirCajon('manual'); }
      else if (accion === 'consulta-inventario') window.location.href = URL.inventario;
      else if (accion === 'cliente') { cerrar(); pedirCliente(); }
      else if (accion === 'nota') { cerrar(); pedirNota(); }
      else if (accion === 'venta-libre') { cerrar(); pedirVentaLibre(); }
      else if (accion === 'movimiento-plata') { cerrar(); elegirMovimiento(); }
      else if (accion === 'otro-ingreso') { cerrar(); pedirOtroIngreso(); }
      else if (accion === 'abono-cartera') { cerrar(); pedirAbono(); }
      else if (accion === 'registrar-gasto') { cerrar(); abrirModalGasto(); }
      else if (accion === 'guardar-cotizacion') { cerrar(); guardarCotizacion(); }
      else if (accion === 'cotizaciones') window.location.href = URL.cotizaciones;
    });
  });

  // ---------------------------------------------------------------
  // 8a. COTIZACIONES (ver app/cotizaciones.py)
  // ---------------------------------------------------------------
  // GUARDAR: el carrito de esta venta se guarda como cotización (COT-0001),
  // se abre para imprimir o mandar por WhatsApp y la venta se cierra.
  async function guardarCotizacion() {
    if (!carrito.length) { aviso('El carrito está vacío: agrega lo que el cliente quiere cotizar.'); return; }
    const datos = await window.pedirDatos({
      titulo: 'Guardar como cotización',
      texto: 'No se cobra ni sale del inventario. Se puede imprimir o mandar por WhatsApp.',
      campos: [
        { nombre: 'nombre', etiqueta: 'Cliente', valor: cliente.nombre, maximo: 120, placeholder: 'Opcional' },
        { nombre: 'telefono', etiqueta: 'Celular (para WhatsApp)', maximo: 30, placeholder: 'Opcional' },
        { nombre: 'validez', etiqueta: 'Válida por (días)', tipo: 'numero', valor: '8', mayorQue: 0 },
        { nombre: 'notas', etiqueta: 'Nota', tipo: 'area', maximo: 300, placeholder: 'Opcional' },
      ],
      textoAceptar: 'Guardar cotización',
    });
    if (datos === null) return;
    const fd = new FormData();
    fd.append('_csrf', csrf());
    fd.append('carrito', JSON.stringify(carrito.map((i) => i.libre
      ? { libre: 1, descripcion: i.nombre, precio: i.precio, cantidad: i.cantidad,
          descuento_pct: i.descuento_pct, iva_tarifa: i.iva_tarifa }
      : { producto_id: i.producto_id, presentacion_id: i.presentacion_id || 0, cantidad: i.cantidad,
          precio: i.precio, descuento_pct: i.descuento_pct })));
    fd.append('cliente_nombre', datos.nombre || '');
    fd.append('cliente_documento', cliente.documento || '');
    fd.append('cliente_telefono', datos.telefono || '');
    fd.append('validez_dias', datos.validez || 8);
    fd.append('notas', datos.notas || '');
    try {
      const resp = await fetch(URL.cotizacionCrear, { method: 'POST', body: fd, credentials: 'same-origin' });
      const json = await resp.json();
      if (!json.ok) { aviso(json.error || 'No se pudo guardar.'); return; }
      window.open(json.url, '_blank');               // para imprimir o mandar por WhatsApp
      limpiarCarrito();
      pintarCarrito();
      aviso('Cotización ' + json.numero + ' guardada (' + peso(json.total) + ').');
    } catch (e) {
      aviso('Error de conexión: ' + e.message);
    }
  }

  // CARGAR: /pos/?cotizacion=12 abre una venta nueva con lo cotizado.
  // Si está vigente, con los precios cotizados (motivo "Cotización COT-…",
  // así no se pregunta); si está vencida, con los precios de hoy.
  async function cargarCotizacionDeLaDireccion() {
    const id = new URLSearchParams(window.location.search).get('cotizacion');
    if (!id) return;
    history.replaceState(null, '', window.location.pathname);   // que no se cargue otra vez al recargar
    try {
      const cot = await (await fetch('/cotizaciones/api/' + encodeURIComponent(id), { credentials: 'same-origin' })).json();
      if (!cot.ok) { aviso('No se encontró la cotización.'); return; }
      if (cot.estado === 'convertida' || cot.estado === 'anulada') {
        aviso('La cotización ' + cot.numero + ' ya está ' + (cot.estado === 'convertida' ? 'vendida' : 'anulada') + '.');
        return;
      }
      const ids = cot.lineas.filter((l) => l.producto_id).map((l) => l.producto_id);
      const prods = ids.length
        ? (await (await fetch(URL.productos + '?ids=' + ids.join(','), { credentials: 'same-origin' })).json()).productos
        : [];
      // Venta nueva (si la actual tiene productos, se abre otra pestaña)
      if (carrito.length) { nuevaVenta(); if (carrito.length) return; }
      const motivo = 'Cotización ' + cot.numero;
      const faltan = [];
      cot.lineas.forEach((l) => {
        if (!l.producto_id) {                    // venta libre (servicio)
          carrito.push({ libre: true, producto_id: null, presentacion_id: 0, presentacion: '', factor: 1,
            stock_base: 0, nombre: l.descripcion, precio: l.precio, precio_original: null, cantidad: l.cantidad,
            descuento_pct: 0, iva_tipo: l.iva_tarifa > 0 ? 'gravado' : 'excluido', iva_tarifa: l.iva_tarifa, costo: null });
          return;
        }
        const prod = prods.find((p) => p.id === l.producto_id);
        const opciones = prod && prod.presentaciones && prod.presentaciones.length ? prod.presentaciones
          : (prod ? [{ id: 0, nombre: '', factor: 1, precio: prod.precio }] : []);
        const pr = opciones.find((o) => o.id === l.presentacion_id);
        if (!prod || !pr || prod.stock <= 0) { faltan.push(l.descripcion); return; }
        const precio = cot.vigente ? l.precio : pr.precio;
        const it = {
          producto_id: prod.id, codigo: prod.codigo, nombre: prod.nombre, concentracion: prod.concentracion,
          precio: precio, precio_original: pr.precio, motivo_precio: null,
          iva_tipo: prod.iva_tipo, iva_tarifa: prod.iva_tarifa, requiere_formula: prod.requiere_formula,
          presentacion_id: pr.id, factor: pr.factor, presentacion: opciones.length > 1 ? pr.nombre : '',
          stock_base: prod.stock, cantidad: l.cantidad, descuento_pct: 0,
        };
        if (Math.abs(precio - pr.precio) > 0.01) { it.motivo_precio = motivo; it.motivo_precio_valor = precio; }
        carrito.push(it);
      });
      cliente = Object.assign({ nombre: '', documento: '' }, cot.cliente);
      nota = motivo;
      ventas[activa].cotizacion_id = cot.id;
      guardarCarrito();
      pintarCarrito();
      aviso('Cargada la ' + motivo + (cot.vigente ? '' : ' (vencida: con los precios de hoy)') +
            (faltan.length ? '. Sin existencias: ' + faltan.join(', ') : '.'));
    } catch (e) {
      aviso('No se pudo cargar la cotización: ' + e.message);
    }
  }

  // ---------------------------------------------------------------
  // 8b. VENTANA "i": INFORMACIÓN DEL PRODUCTO
  // ---------------------------------------------------------------
  // Flujo: tocar la "i" -> abrirInfoProducto(id) -> pide los datos al
  // servidor -> pintarInfo(p) los pone en la ventana.
  const modalInfo = $('modal-info-producto');
  const NEGOCIO = ($('negocio-nombre') && $('negocio-nombre').value) || 'Droguería';
  let productoInfo = null;   // datos del producto que se está mostrando (para "Editar")

  // "2028-05-01" o "2028-05-01 10:00:00" -> "01/05/2028" (formato colombiano)
  function fechaCorta(iso) {
    if (!iso) return '—';
    const p = String(iso).slice(0, 10).split('-');
    return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : iso;
  }

  // Muestra 9 como "9" y 2.5 como "2,5"
  const cant = (n) => (+(+n).toFixed(2)).toLocaleString('es-CO');

  // Pinta una tabla sencilla. columnas = ['Lote', 'Vence', ...], filas = [[...], [...]]
  function tabla(columnas, filas) {
    return '<table class="info-tabla"><tr>' + columnas.map((c) => '<th>' + esc(c) + '</th>').join('') + '</tr>' +
      filas.map((f) => '<tr>' + f.map((celda) => '<td>' + celda + '</td>').join('') + '</tr>').join('') +
      '</table>';
  }

  function cerrarInfoProducto() {
    if (modalInfo) modalInfo.classList.add('modal-oculto');
    productoInfo = null;
    inputBusqueda.focus();
  }

  async function abrirInfoProducto(id) {
    if (!modalInfo) return;
    $('info-nombre').textContent = 'Cargando…';
    ['info-precio', 'info-a-la-mano', 'info-iva', 'info-inventario-resumen', 'info-otros-lotes', 'info-stock-minimo']
      .forEach((x) => { $(x).textContent = ''; });
    ['info-insignias', 'info-detalle', 'info-lotes', 'info-compras', 'info-finanzas'].forEach((x) => { $(x).innerHTML = ''; });
    modalInfo.classList.remove('modal-oculto');
    try {
      // La dirección termina en /0; cambiamos ese 0 por el id del producto
      const resp = await fetch(URL.productoInfo.replace(/0$/, String(id)), { credentials: 'same-origin' });
      const json = await resp.json();
      if (!json.ok) { $('info-nombre').textContent = json.error || 'No se pudo cargar.'; return; }
      productoInfo = json.producto;
      pintarInfo(productoInfo);
    } catch (e) {
      $('info-nombre').textContent = 'Error de conexión: ' + e.message;
    }
  }

  function pintarInfo(p) {
    // ---- Franja amarilla ----
    $('info-nombre').textContent = p.nombre + (p.concentracion ? ' ' + p.concentracion : '');
    // Precio de lo que se vende normalmente (ej. "Sobre x 10 · $1.800"), no el de la tableta suelta
    const defInfo = defectoDe(p);
    $('info-precio').textContent = (defInfo.id ? defInfo.nombre + ' · ' : '') + peso(defInfo.precio);
    // "A la mano" como se vende (29 sobres + 5 tab.) y entre paréntesis en pastas
    $('info-a-la-mano').textContent = 'A la mano: ' + textoExistencias(p, p.stock) +
      (defectoDe(p).factor > 1 ? ' (' + cant(p.stock) + ' en total)' : '');
    $('info-iva').textContent = p.iva_tipo === 'gravado'
      ? 'IVA: ' + cant(p.iva_tarifa) + ' % (= ' + peso(p.iva_valor) + ')'
      : 'IVA: ' + (p.iva_tipo === 'exento' ? 'Exento' : 'Excluido') + ' (= $0)';
    // Principio activo y "sirve para" (los usos), debajo del nombre
    const detalle = [];
    if (p.principio_activo) detalle.push('🧪 ' + esc(p.principio_activo));
    if (p.usos && p.usos.length) detalle.push('🩺 Sirve para: ' + esc(p.usos.join(', ')));
    $('info-detalle').innerHTML = detalle.join(' &nbsp;·&nbsp; ');
    $('info-insignias').innerHTML = [
      p.requiere_formula ? '<span class="info-insignia">📋 Requiere fórmula</span>' : '',
      p.cadena_frio ? '<span class="info-insignia">❄️ Cadena de frío</span>' : '',
      p.control_especial ? '<span class="info-insignia info-insignia-roja">🔒 Control especial</span>' : '',
    ].join('');

    // ---- 1. Inventario ----
    $('info-inventario-resumen').innerHTML =
      esc(NEGOCIO) + ': <strong>' + cant(p.stock) + '</strong> unidades disponibles para vender';
    $('info-lotes').innerHTML = p.lotes.length
      ? tabla(['Lote', 'Vence', 'Cant.', ''], p.lotes.map((l, i) => [
          esc(l.lote || '—'), fechaCorta(l.vencimiento), cant(l.cantidad),
          i === 0 ? '<span class="info-primero">🟢 sale primero</span>' : '',
        ]))
      : '<p class="suave">No hay lotes disponibles para vender.</p>';
    // Avisa si hay mercancía que NO se puede vender todavía
    const o = p.otros_lotes, avisos = [];
    if (o.cuarentena) avisos.push(o.cuarentena + ' en cuarentena');
    if (o.bloqueados) avisos.push(o.bloqueados + ' bloqueado(s)');
    if (o.vencidos) avisos.push(o.vencidos + ' vencido(s)');
    $('info-otros-lotes').textContent = avisos.length ? '⚠️ Otros lotes: ' + avisos.join(' · ') : '';

    // ---- 2. Reabastecimiento: últimas 4 compras ----
    $('info-compras').innerHTML = p.compras.length
      ? tabla(['Fecha', 'Proveedor', 'Recepción', 'Cant.', 'Costo'], p.compras.map((c) => [
          fechaCorta(c.fecha), esc(c.proveedor), esc(c.numero), cant(c.cantidad), peso(c.costo),
        ]))
      : '<p class="suave">Aún no hay compras registradas por recepción técnica.</p>';
    if (p.stock_minimo > 0) {
      $('info-stock-minimo').textContent = 'Stock mínimo: ' + cant(p.stock_minimo) + '  →  ' +
        (p.stock > p.stock_minimo ? '✅ por encima' : '⚠️ hay que pedir');
    }

    // ---- 3. Finanzas (1 unidad) ----
    const filas = [
      ['Precio sin IVA', peso(p.precio_sin_iva)],
      ['Costo', peso(p.costo) + ' <span class="suave">(' + esc(p.costo_origen) + ')</span>'],
      ['Margen', '<span class="' + (p.margen < 0 ? 'info-negativo' : '') + '">' +
        peso(p.margen) + ' (' + cant(p.margen_pct) + ' %)</span>'],
    ];
    if (p.precio_maximo > 0) filas.push(['Precio máximo', peso(p.precio_maximo)]);
    $('info-finanzas').innerHTML = filas.map((f) => '<dt>' + f[0] + '</dt><dd>' + f[1] + '</dd>').join('');

    // Presentaciones (solo si hay más de una): precio, cuánto trae y margen de cada una
    const presInfo = $('info-presentaciones');
    if (presInfo) {
      presInfo.innerHTML = p.presentaciones && p.presentaciones.length > 1
        ? tabla(['Presentación', 'Trae', 'Precio', 'Margen'], p.presentaciones.map((x) => [
            esc(x.nombre), cant(x.factor), peso(x.precio),
            '<span class="' + (x.margen < 0 ? 'info-negativo' : '') + '">' +
              peso(x.margen) + ' (' + cant(x.margen_pct) + ' %)</span>',
          ]))
        : '';
    }
  }

  if (modalInfo) {
    $('info-cerrar').addEventListener('click', cerrarInfoProducto);
    $('info-ok').addEventListener('click', cerrarInfoProducto);
    // Clic en el fondo oscuro (fuera de la caja) también cierra
    modalInfo.addEventListener('click', (e) => { if (e.target === modalInfo) cerrarInfoProducto(); });
    if ($('info-editar')) $('info-editar').addEventListener('click', () => { if (productoInfo) abrirEditar(productoInfo); });
  }

  // ---------------------------------------------------------------
  // 8c. VENTANA "EDITAR PRODUCTO" (encima de la "i")
  // ---------------------------------------------------------------
  // Versión 1.1.12: el código de la ventana se pasó a static/js/editar_producto.js
  // (la usa también la toma de inventario). Aquí solo se abre y se dice qué hacer
  // después de guardar: volver a pintar la "i", el carrito y las tarjetas.
  function abrirEditar(p) {
    window.EditarProducto.abrir(p, {
      alGuardar: async function (id) {
        await abrirInfoProducto(id);                 // la "i" se vuelve a pintar con los datos nuevos
        if (productoInfo) refrescarEnCarrito(productoInfo);
        buscar(false);                               // y las tarjetas también
      },
    });
  }

  // Si se cambió un producto que está en el carrito, actualizamos su línea.
  // Si el cajero NO le había cambiado el precio a mano, toma el precio nuevo
  // (el de SU presentación: unidad, sobre, caja...).
  function refrescarEnCarrito(p) {
    let tocado = false;
    carrito.forEach((it) => {
      if (it.producto_id !== p.id) return;
      const sinCambioManual = Math.abs(it.precio - it.precio_original) <= 0.01;
      it.nombre = p.nombre;
      it.iva_tipo = p.iva_tipo;
      it.iva_tarifa = p.iva_tarifa;
      it.requiere_formula = p.requiere_formula;
      const opcion = (p.presentaciones || []).find((x) => x.id === (it.presentacion_id || 0));
      const nuevo = opcion ? opcion.precio : (!it.presentacion_id ? p.precio : null);
      if (nuevo != null) {
        it.precio_original = nuevo;
        if (sinCambioManual) it.precio = nuevo;
      }
      if (p.control_especial) aviso('"' + p.nombre + '" ahora es de control especial: no se podrá cobrar desde el POS.');
      tocado = true;
    });
    if (tocado) pintarCarrito();
  }

  // Escape cierra la ventana de ARRIBA primero (Editar), y luego la "i"
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (modalPres && !modalPres.classList.contains('modal-oculto')) { cerrarPresentacion(); e.stopImmediatePropagation(); }
    else if (modalInfo && !modalInfo.classList.contains('modal-oculto')) { cerrarInfoProducto(); e.stopImmediatePropagation(); }
  }, true);

  // ---------------------------------------------------------------
  // 8d. VENTANA "¿CÓMO LO VENDES?" (elegir presentación)
  // ---------------------------------------------------------------
  // Un botón por presentación: Tableta $200 · Sobre x 10 $1.800 · Caja x 100 $15.000.
  // Las que ya no alcanzan con el stock aparecen apagadas.
  const modalPres = $('modal-presentacion');
  let productoEligiendo = null;

  function elegirPresentacion(prod) {
    if (!modalPres) { agregar(prod, 0); return; }
    productoEligiendo = prod;
    $('pres-producto').textContent = prod.nombre + (prod.concentracion ? ' ' + prod.concentracion : '') +
      ' · hay ' + textoExistencias(prod, prod.stock);
    // Unidades que ya están en el carrito de este producto (cualquier presentación)
    const enCarrito = carrito.reduce((suma, x) =>
      x.producto_id === prod.id ? suma + x.cantidad * x.factor : suma, 0);
    $('pres-opciones').innerHTML = prod.presentaciones.filter((x) => x.vendible !== false).map((x, i) => {
      const alcanza = prod.stock - enCarrito >= x.factor - 1e-9;
      const trae = x.factor === 1 ? 'unidad de inventario' : 'trae ' + (+x.factor.toFixed(2));
      return '<button type="button" class="pres-opcion" data-pres="' + x.id + '"' + (alcanza ? '' : ' disabled') + '>' +
        '<span class="pres-tecla">' + (i + 1) + '</span>' +
        '<span><span class="pres-nombre">' + esc(x.nombre) + '</span>' +
        '<span class="pres-detalle">' + trae + (alcanza ? '' : ' · no alcanza el stock') + '</span></span>' +
        '<span class="pres-precio">' + peso(x.precio) + '</span></button>';
    }).join('');
    modalPres.classList.remove('modal-oculto');
    const primera = modalPres.querySelector('.pres-opcion:not([disabled])');
    if (primera) primera.focus();
  }

  function cerrarPresentacion() {
    if (modalPres) modalPres.classList.add('modal-oculto');
    productoEligiendo = null;
    inputBusqueda.focus();
  }

  if (modalPres) {
    $('pres-cerrar').addEventListener('click', cerrarPresentacion);
    modalPres.addEventListener('click', (e) => {
      if (e.target === modalPres) { cerrarPresentacion(); return; }
      const boton = e.target.closest('.pres-opcion');
      if (!boton || boton.disabled || !productoEligiendo) return;
      const prod = productoEligiendo;
      cerrarPresentacion();
      agregar(prod, +boton.dataset.pres);
    });
    // Atajo de teclado: 1, 2, 3... eligen la opción de ese número
    modalPres.addEventListener('keydown', (e) => {
      if (!/^[1-9]$/.test(e.key)) return;
      const boton = modalPres.querySelectorAll('.pres-opcion')[+e.key - 1];
      // stopPropagation: que la misma tecla NO llegue también al teclado del carrito
      // (si no, el "2" que eligió "Sobre" pondría además cantidad 2)
      if (boton) { e.preventDefault(); e.stopPropagation(); boton.click(); }
    });
  }

  // ---------------------------------------------------------------
  // 9. ARRANQUE
  // ---------------------------------------------------------------
  let temporizador = null;
  // Cuánto espera para buscar después de la última letra. Era 250 ms; ahora 120
  // para que los resultados salgan más rápido (versión 1.1.5).
  const BUSQUEDA_MS = 120;

  // La "X" del buscador: borra la búsqueda de un toque (solo se ve si hay texto)
  const btnLimpiar = $('pos-limpiar-busqueda');
  function actualizarX() { if (btnLimpiar) btnLimpiar.hidden = !inputBusqueda.value; }
  if (btnLimpiar) {
    btnLimpiar.addEventListener('mousedown', (e) => e.preventDefault());
    btnLimpiar.addEventListener('click', () => {
      inputBusqueda.value = '';
      actualizarX();
      inputBusqueda.focus();
      clearTimeout(temporizador);
      buscar(false);
    });
  }

  // El lector también puede escanear con el cursor EN el buscador. Se anota qué
  // había escrito antes de que empezara la "ráfaga" rápida de caracteres: si al
  // Enter resulta que fue el lector, se devuelve la búsqueda a como estaba.
  const rafaga = { antes: '', n: 0, ultima: 0 };
  inputBusqueda.addEventListener('keydown', (e) => {
    const ahora = performance.now();
    if (e.key.length === 1) {
      if (ahora - rafaga.ultima >= LECTOR_MS) { rafaga.antes = inputBusqueda.value; rafaga.n = 1; }
      else rafaga.n += 1;
      rafaga.ultima = ahora;
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    clearTimeout(temporizador);
    // Versión 1.1.17: Enter con el buscador VACÍO y productos en el carrito = cobrar
    if (!inputBusqueda.value.trim() && carrito.length) { abrirPago(); return; }
    const fueLector = rafaga.n >= 4 && ahora - rafaga.ultima < 150 &&
      inputBusqueda.value.startsWith(rafaga.antes);
    if (fueLector) {
      const codigo = inputBusqueda.value.slice(rafaga.antes.length).trim();
      inputBusqueda.value = rafaga.antes;          // la búsqueda queda como estaba
      actualizarX();
      rafaga.n = 0;
      numeroBusqueda++;                            // descarta búsquedas a medias del código
      buscar(false);                               // vuelve a mostrar la lista de antes
      escanear(codigo);
    } else {
      buscar(true);
    }
  });
  // Versión 1.1.6 (como el programa anterior): al hacer CLIC en el buscador viniendo
  // de otra parte, se selecciona todo lo escrito. Si se escribe, reemplaza la
  // búsqueda; si no, el texto se queda. Solo con el mouse: cuando el programa pasa
  // solo al buscador (irAlBuscador) NO se selecciona, para no borrar la letra escrita.
  inputBusqueda.addEventListener('mousedown', (e) => {
    if (document.activeElement === inputBusqueda) return;   // ya estaba ahí: clic normal
    e.preventDefault();                                     // evita que el clic quite la selección
    inputBusqueda.focus();
    inputBusqueda.select();
  });
  actualizarX();
  inputBusqueda.addEventListener('input', () => {
    actualizarX();
    clearTimeout(temporizador);
    temporizador = setTimeout(() => buscar(false), BUSQUEDA_MS);
  });

  grid.addEventListener('click', (e) => {
    // Si tocaron la "i", mostramos la información y NO agregamos al carrito
    const botonInfo = e.target.closest('.pos-card-info-btn');
    if (botonInfo) { e.stopPropagation(); abrirInfoProducto(+botonInfo.dataset.infoId); return; }
    const tarjeta = e.target.closest('.pos-card');
    if (!tarjeta) return;
    if (tarjeta.dataset.rapida) {               // versión 1.1.13: venta rápida (fotocopia, dulcería...)
      const vr = ventasRapidas.find((v) => v.id === +tarjeta.dataset.rapida);
      if (vr) agregarVentaRapida(vr);
      return;
    }
    const prod = productosMostrados.find((p) => p.id === +tarjeta.dataset.id);
    if (!prod) return;
    // Tocar "📦 Otras: ..." abre "¿Cómo lo vendes?" para escoger otra presentación
    if (e.target.closest('[data-elegir]') && vendibles(prod).length > 1) {
      if (prod.control_especial) agregar(prod);        // muestra el aviso de siempre
      else if (prod.stock <= 0) aviso('Producto agotado.');
      else elegirPresentacion(prod);
    } else {
      agregar(prod);
    }
    // Versión 1.1.5: el cursor queda en el producto del carrito (lo hace agregar).
    // Si se abrió "¿Cómo lo vendes?", el foco se queda en sus botones (teclas 1, 2, 3).
  });

  // F4 = nueva venta (atender a otro cliente). Funciona aunque se esté
  // escribiendo en el buscador, pero no con una ventana abierta.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'F4') return;
    if (document.querySelector('[id^="modal-"]:not(.modal-oculto)')) return;
    e.preventDefault();
    nuevaVenta();
  });

  // Pestañas de ventas: cambiar, descartar o abrir una nueva
  const tabsVentas = $('pos-ventas-tabs');
  if (tabsVentas) {
    tabsVentas.addEventListener('click', (e) => {
      const ir = e.target.closest('[data-venta]');
      const cerrar = e.target.closest('[data-cerrar]');
      if (cerrar) cerrarVenta(+cerrar.dataset.cerrar);
      else if (ir) cambiarVenta(+ir.dataset.venta);
      else if (e.target.closest('#pos-venta-nueva')) nuevaVenta();
    });
  }

  // ---------------------------------------------------------------
  // CATEGORÍAS EN UNA FILA (versión 1.1.14)
  // ---------------------------------------------------------------
  // Antes las 17 categorías ocupaban 4 filas (y en el celular, toda la pantalla).
  // Ahora se muestran las que caben en UNA fila y las demás pasan al botón «Más ▾».
  // Si se escoge una del menú, el botón «Más» muestra su nombre (ej. «Dermatológicos ▾»).
  const filaCat = $('pos-categorias');
  const btnMas = $('pos-cat-mas');
  const menuMas = $('pos-cat-menu');

  function escogerCategoria(cat) {
    categoria = cat;
    filaCat.querySelectorAll('.pos-cat[data-cat]').forEach((b) => b.classList.toggle('activo', b.dataset.cat === cat));
    // ¿La escogida está escondida en «Más»? Entonces «Más» se marca y lleva su nombre
    const escondida = filaCat.querySelector('.pos-cat[data-cat="' + cat + '"][hidden]');
    btnMas.classList.toggle('activo', !!escondida);
    btnMas.textContent = (escondida ? escondida.textContent : 'Más') + ' ▾';
    cerrarMenuCat();
    buscar(false);
  }
  function cerrarMenuCat() {
    menuMas.hidden = true;
    btnMas.setAttribute('aria-expanded', 'false');
  }

  // Mide cuáles caben. Se llama al cargar y cada vez que cambia el ancho de la ventana.
  function acomodarCategorias() {
    const chips = Array.from(filaCat.querySelectorAll('.pos-cat[data-cat]'));
    chips.forEach((b) => { b.hidden = false; });
    btnMas.hidden = false;
    btnMas.textContent = 'Más ▾';
    const limite = filaCat.clientWidth - btnMas.offsetWidth - 8;     // lo que queda a la derecha para «Más»
    const arriba = filaCat.firstElementChild.offsetTop;              // la primera fila
    const sobran = chips.filter((b) => b.dataset.cat !== '' &&       // «Todas» siempre se ve
      (b.offsetTop > arriba + 4 || b.offsetLeft + b.offsetWidth > limite));
    sobran.forEach((b) => { b.hidden = true; });
    btnMas.hidden = !sobran.length;
    menuMas.innerHTML = sobran.map((b) =>
      '<button type="button" role="menuitem" data-cat="' + esc(b.dataset.cat) + '">' + esc(b.textContent) + '</button>').join('');
    escogerCategoriaSinBuscar();
  }
  // Después de reacomodar: vuelve a marcar la categoría escogida (sin buscar otra vez)
  function escogerCategoriaSinBuscar() {
    const escondida = filaCat.querySelector('.pos-cat[data-cat="' + categoria + '"][hidden]');
    btnMas.classList.toggle('activo', !!escondida);
    if (escondida) btnMas.textContent = escondida.textContent + ' ▾';
  }

  filaCat.addEventListener('click', (e) => {
    if (e.target.closest('#pos-cat-mas')) {
      const abrir = menuMas.hidden;
      menuMas.hidden = !abrir;
      btnMas.setAttribute('aria-expanded', String(abrir));
      return;
    }
    const opcion = e.target.closest('.pos-cat-menu button');
    if (opcion) { escogerCategoria(opcion.dataset.cat); return; }
    const boton = e.target.closest('.pos-cat');
    // "+ Venta libre" vive en esta fila pero NO es un filtro: tiene su propio clic
    if (!boton || boton.classList.contains('pos-cat-libre') || boton === btnMas) return;
    escogerCategoria(boton.dataset.cat);
  });
  // Clic fuera del menú o Esc: se cierra
  document.addEventListener('click', (e) => { if (!menuMas.hidden && !e.target.closest('#pos-categorias')) cerrarMenuCat(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menuMas.hidden) cerrarMenuCat(); });
  let esperaCat = null;
  window.addEventListener('resize', () => { clearTimeout(esperaCat); esperaCat = setTimeout(acomodarCategorias, 120); });
  acomodarCategorias();
  // El menú lateral se recoge con una animación: se vuelve a medir cuando termina
  setTimeout(acomodarCategorias, 450);
  const btnLateral = $('toggleSidebar');
  if (btnLateral) btnLateral.addEventListener('click', () => setTimeout(acomodarCategorias, 450));
  // Las letras (fuente Inter) a veces llegan un instante después y cambian los anchos
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(acomodarCategorias);

  pintarCarrito();
  buscar(false);
  cargarCotizacionDeLaDireccion();
})();
