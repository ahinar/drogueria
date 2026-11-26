// =====================================================================
// NUEVA RECEPCIÓN TÉCNICA (y «Continuar recibiendo») — app/templates/recepciones/form.html
// ---------------------------------------------------------------------
// Versión 1.1.15: este código vivía DENTRO de la página (unas 1.050 líneas). Ahora está
// aquí, en su propio archivo: el navegador lo guarda en memoria y es más fácil de leer.
// Lo que necesita del servidor (si la droguería declara IVA, las unidades de medida y
// los principios activos) llega en <script type="application/json" id="recepcion-datos">.
// =====================================================================
  // Todas las unidades de medida (para la columna UdM de cada línea: CAJA X 12, SELLO X 10…)
  // ¿La droguería declara IVA? (Configuración, versión 1.1.6). Cambia qué costo por unidad se muestra.
  // Versión 1.1.15: los datos del servidor llegan en <script id="recepcion-datos"> (JSON),
  // porque este archivo ya no vive dentro de la página (ver recepciones/form.html).
  const DATOS_RECEPCION = JSON.parse(document.getElementById('recepcion-datos').textContent);
  const DECLARA_IVA = DATOS_RECEPCION.declara_iva;
  const UNIDADES = DATOS_RECEPCION.unidades;
(function () {
  const body = document.getElementById('lineas-body');
  const csrfToken = document.querySelector('input[name="_csrf"]').value;
  const panel = document.getElementById('panel-resultados');
  let inputActivo = null;

  function escaparHTML(s) {
    const d = document.createElement('div');
    d.textContent = s;
    return d.innerHTML;
  }

  function actualizarHint(wrap) {
    const hidden = wrap.querySelector('.linea-producto-id');
    const hint = wrap.parentElement.querySelector('.hint-rs');
    if (!hint) return;
    const id = hidden.value;
    const btnTec = wrap.parentElement.querySelector('.btn-tecnicos');
    if (btnTec) btnTec.hidden = !id;
    if (!id) {
      hint.textContent = 'RS: —';
      hint.classList.remove('sin-rs');
      return;
    }
    const partes = [];
    if (hidden.dataset.rs) {
      let t = 'RS: ' + hidden.dataset.rs;
      if (hidden.dataset.rsVence) t += ' · vence ' + hidden.dataset.rsVence;
      partes.push(t);
    } else {
      partes.push('⚠ SIN registro INVIMA');
    }
    if (hidden.dataset.frio === '1') partes.push('❄ Frío');
    if (hidden.dataset.control === '1') partes.push('⚠ Control');
    hint.textContent = partes.join(' · ');
    hint.classList.toggle('sin-rs', !hidden.dataset.rs);
  }

    function ajustarRequeridos(tr) {
    const hidden = tr.querySelector('.linea-producto-id');
    const lote = tr.querySelector('input[name="linea_lote"]');
    const vence = tr.querySelector('input[name="linea_vencimiento"]');
    const tempIng = tr.querySelector('.input-temp-ingreso');
    if (!hidden || !lote || !vence) return;
    // Cantidad, UdM ("Viene en") y costo: OBLIGATORIOS cuando la línea tiene
    // producto (versión 1.1.3, pedido de Fernando). Si la línea está vacía,
    // nada es obligatorio: así una línea sin usar no impide guardar.
    const conProducto = !!hidden.value;
    ['input[name="linea_cantidad_recibida"]', 'input[name="linea_costo"]', '.linea-pres'].forEach(function (q) {
      const campo = tr.querySelector(q);
      if (campo) campo.required = conProducto;
    });
    if (!hidden.value) {
      lote.required = false;
      vence.required = false;
      if (tempIng) { tempIng.style.display = 'none'; tempIng.required = false; }
    } else {
      const maneja = hidden.dataset.vence === '1';
      const frio = hidden.dataset.frio === '1';
      lote.required = maneja;
      vence.required = maneja;
      if (tempIng) {
        tempIng.style.display = frio ? '' : 'none';
        tempIng.required = frio;
        if (!frio) tempIng.value = '';
      }
    }
  }

  // ---- "VIENE EN": en qué presentación llegó (Tableta, Sobre x 10, Caja x 100) ----
  // La cantidad y el costo se escriben como en la factura (3 cajas a $25.000);
  // el servidor los pasa a unidades de inventario (300 tabletas a $250).
  function llenarPresentaciones(tr, p, presentacionId) {
    const sel = tr.querySelector('.linea-pres');
    if (!sel) return;
    const lista = (p.presentaciones && p.presentaciones.length)
      ? p.presentaciones : [{ id: 0, nombre: p.unidad || 'Unidad', factor: 1 }];
    sel.innerHTML = lista.map(function (o) {
      return '<option value="' + o.id + '" data-factor="' + o.factor + '"' +
        (o.defecto ? ' data-defecto="1"' : '') + (o.cuenta ? ' data-cuenta="' + o.cuenta + '"' : '') + '>' +
        escaparHTML(o.nombre) + '</option>';
    }).join('');
    prepararSelector(sel);
    completarUnidades(sel);
    sel.value = String(presentacionId || 0);
    if (sel.selectedIndex < 0) sel.selectedIndex = 0;
    sel.dataset.anterior = sel.value;
    equivalenciaLinea(tr);
  }
  // Guarda en el selector lo que hace falta para convertir:
  //   base      = unidad de inventario (Tableta)        baseCant = cuántas mínimas trae (1; 10 si es SELLO X 10)
  //   venta     = cómo se vende normalmente (Sello x 10) ventaFactor = cuántas de inventario trae (10)
  function prepararSelector(sel) {
    const primera = sel.options[0];
    const venta = sel.querySelector('option[data-defecto="1"]') || primera;
    sel.dataset.base = primera ? primera.textContent.trim() : 'unidades';
    sel.dataset.baseCant = primera && primera.dataset.cuenta ? primera.dataset.cuenta : '1';
    sel.dataset.venta = venta ? venta.textContent.trim() : '';
    sel.dataset.ventaFactor = venta ? (venta.dataset.factor || '1') : '1';
  }
  // ---- COLUMNA UdM: además de las presentaciones del producto, CUALQUIER unidad ----
  // (el aceite se vende por Unidad pero llegó en CAJA X 12).
  // Valor "u<id>" = unidad de medida; el servidor calcula cuántas trae.
  // Al final: "+ Crear unidad…" para una que no existe (ej. CAJA X 300).
  function completarUnidades(sel) {
    sel.querySelectorAll('optgroup, option[value="nueva"], option[value="otra"]').forEach(function (o) { o.remove(); });
    const propias = [...sel.options].map(function (o) { return o.textContent.trim().toLowerCase(); });
    const grupo = document.createElement('optgroup');
    grupo.label = 'Otras unidades';
    // Si el inventario se cuenta en algo que trae varias (SELLO X 10), una
    // CAJA X 150 son 150 ÷ 10 = 15 de inventario (igual que en el servidor:
    // recepciones._presentacion_por_unidad)
    const baseCant = parseFloat(sel.dataset.baseCant) || 1;
    UNIDADES.forEach(function (u) {
      const cant = window.cantidadDeUnidad(u.nombre, u.cantidad) / baseCant;    // "CAJA X 12" -> 12
      if (cant <= 1 || propias.includes(u.nombre.toLowerCase())) return;
      const o = document.createElement('option');
      o.value = 'u' + u.id;
      o.dataset.factor = +cant.toFixed(4);
      o.textContent = u.nombre;
      grupo.appendChild(o);
    });
    if (grupo.children.length) sel.appendChild(grupo);
    const crear = document.createElement('option');
    crear.value = 'nueva';
    crear.textContent = '+ Crear unidad (ej. CAJA X 12)…';
    sel.appendChild(crear);
  }

  // "+ Crear unidad…": pide el nombre y cuántas trae, la crea y la deja escogida
  async function crearUnidadDesdeLinea(sel) {
    const anterior = sel.dataset.anterior || '0';
    const datos = await window.pedirDatos({
      titulo: 'Nueva unidad de medida',
      texto: 'Ej: CAJA X 12, CAJA X 300, SELLO X 7. Cuántas trae se lee del nombre.',
      campos: [
        { nombre: 'nombre', etiqueta: 'Nombre', obligatorio: true },
        { nombre: 'cantidad', etiqueta: '¿Cuántas unidades trae? (si el nombre no lo dice)', tipo: 'numero', minimoNumero: 2 },
      ],
      textoAceptar: 'Crear',
    });
    if (!datos) { sel.value = anterior; return; }
    const fd = new FormData();
    fd.append('_csrf', csrfToken);
    fd.append('nombre', datos.nombre);
    fd.append('cantidad', datos.cantidad || '');
    try {
      const resp = await fetch('/recepciones/api/crear-unidad', { method: 'POST', body: fd, credentials: 'same-origin' });
      const json = await resp.json();
      if (!json.ok) { window.avisar(json.error || 'No se pudo crear.', 'error'); sel.value = anterior; return; }
      if (!UNIDADES.some(function (u) { return u.id === json.id; })) {
        UNIDADES.push({ id: json.id, nombre: json.nombre, cantidad: parseFloat(json.cantidad) || 1 });
        UNIDADES.sort(window.compararUnidades);     // en su lugar por tamaño (versión 1.1.6)
      }
      // Que aparezca en TODAS las líneas, y queda escogida en esta
      body.querySelectorAll('.linea-pres').forEach(function (s) {
        const v = s.value;
        completarUnidades(s);
        s.value = v === 'nueva' ? 'u' + json.id : v;
      });
      if (sel.value !== 'u' + json.id) sel.value = 'u' + json.id;
      window.avisar('Unidad ' + json.nombre + ' lista.', 'ok');
    } catch (e) {
      window.avisar('Error de conexión: ' + e.message, 'error');
      sel.value = anterior;
    }
    recalcularTotales();
    equivalenciaLinea(sel.closest('tr'));
  }

  // Debajo de la cantidad: "= 300 Tableta · $250 c/u"
  function equivalenciaLinea(tr) {
    const sel = tr.querySelector('.linea-pres');
    const nota = tr.querySelector('.linea-equivale');
    if (!sel || !nota) return;
    // "Otra caja…" muestra la casilla de cuántas trae
    const otro = tr.querySelector('.linea-otro');
    if (otro) {
      otro.hidden = sel.value !== 'otra';
      otro.required = sel.value === 'otra';
      otro.placeholder = '¿Cuántas ' + (sel.dataset.base || 'unidades').toLowerCase() + ' trae?';
    }
    const factor = factorLinea(tr);
    const cant = parseFloat(tr.querySelector('input[name="linea_cantidad_recibida"]').value) || 0;
    // Costo CON IVA (versión 1.1.6): es lo que de verdad cuesta cada sello o tableta
    // mientras la droguería no declare IVA. Si la factura ya lo incluye, queda igual.
    const tasaIva = (parseFloat((tr.querySelector('.linea-iva') || {}).value) || 0) / 100;
    const yaIncluye = document.getElementById('precios-con-iva') && document.getElementById('precios-con-iva').checked;
    const costoEscrito = parseFloat(tr.querySelector('input[name="linea_costo"]').value) || 0;
    const conIva = yaIncluye ? costoEscrito : costoEscrito * (1 + tasaIva);
    // Si la droguería DECLARA IVA (Configuración), el costo que cuenta es SIN IVA
    const costo = DECLARA_IVA ? conIva / (1 + tasaIva) : conIva;
    const base = sel.dataset.base || 'unidades';
    const total = cant * factor;                                   // en unidades de inventario
    const ventaFactor = parseFloat(sel.dataset.ventaFactor) || 1;
    const n = function (x) { return String(+x.toFixed(2)).replace('.', ','); };
    const pesos = function (x) { return '$' + Math.round(x).toLocaleString('es-CO'); };
    if (!(factor > 1) || !(cant > 0)) { nota.textContent = ''; return; }
    if (ventaFactor > 1 && Math.abs(factor - ventaFactor) > 1e-9) {
      // El producto se vende por Sello x 10 (por ejemplo) y llegó en otra cosa:
      // "= 15 Sello x 10 (150 Tableta) · $2.000 c/Sello x 10"
      const enteros = Math.floor(total / ventaFactor + 1e-9);
      const resto = +(total - enteros * ventaFactor).toFixed(4);
      const partes = [];
      if (enteros) partes.push(enteros + ' ' + sel.dataset.venta);
      if (resto > 1e-9) partes.push(n(resto) + ' ' + base);
      nota.textContent = '= ' + partes.join(' + ') + ' (' + n(total) + ' ' + base + ')' +
        (costo > 0 ? ' · ' + pesos(costo / factor * ventaFactor) + ' c/' + sel.dataset.venta : '');
    } else {
      // Se vende por unidad, o llegó justo en la unidad de venta: "= 30 Tableta · $250 c/u"
      nota.textContent = '= ' + n(total) + ' ' + base + (costo > 0 ? ' · ' + pesos(costo / factor) + ' c/u' : '');
    }
  }
  function factorLinea(tr) {
    const sel = tr.querySelector('.linea-pres');
    const opt = sel && sel.options[sel.selectedIndex];
    if (opt && opt.value === 'otra') {
      return parseFloat(tr.querySelector('.linea-otro').value) || 1;
    }
    return opt ? parseFloat(opt.dataset.factor) || 1 : 1;
  }

  function seleccionarProducto(wrap, p, presentacionId) {
    const input = wrap.querySelector('.buscar-producto');
    const hidden = wrap.querySelector('.linea-producto-id');
    input.value = p.codigo + ' · ' + p.nombre + (p.concentracion ? ' ' + p.concentracion : '')
                + (p.laboratorio ? ' — ' + p.laboratorio : '');
    hidden.value = p.id;
    hidden.dataset.rs = p.registro || '';
    hidden.dataset.rsVence = p.registro_vence || '';
    hidden.dataset.vence = p.maneja_vencimiento ? '1' : '0';
    hidden.dataset.frio = p.cadena_frio ? '1' : '0';
    hidden.dataset.control = p.control_especial ? '1' : '0';
    // Versión 1.1.17: costo por unidad de la última compra (para «▲ subió 23 %»)
    hidden.dataset.ultimoCosto = p.ultimo_costo || '';
    // Versión 1.1.21: precio de venta de UNA unidad y su nombre (para «¿Llegó en caja?»)
    hidden.dataset.precio = p.precio || '';
    hidden.dataset.unidad = p.unidad || '';
    actualizarHint(wrap);
    ocultarPanel();
    const tr = wrap.closest('tr');
    if (tr) {
      ajustarRequeridos(tr);
      llenarPresentaciones(tr, p, presentacionId);
      // IVA de la ficha del producto (versión 1.1.6). Si la factura dice otro, se cambia a mano.
      const selIva = tr.querySelector('.linea-iva');
      if (selIva) {
        const t = String(+(p.iva || 0));
        if (!Array.from(selIva.options).some((o) => o.value === t)) {
          const o = document.createElement('option'); o.value = t; o.textContent = t + ' %'; selIva.appendChild(o);
        }
        selIva.value = t;
      }
      recalcularTotales();
    }
  }

  function ocultarPanel() {
    panel.classList.add('panel-resultados-oculto');
    panel.classList.remove('panel-resultados');
    panel.innerHTML = '';
  }

  function posicionarPanel(input) {
    const r = input.getBoundingClientRect();
    panel.style.position = 'absolute';
    panel.style.top = (r.bottom + window.scrollY + 2) + 'px';
    panel.style.left = (r.left + window.scrollX) + 'px';
    panel.style.width = Math.max(r.width, 480) + 'px';
  }

  function mostrarResultados(input, resultados) {
    if (!resultados.length) {
      panel.innerHTML = '<div class="resultado-vacio">Sin resultados. Usa el botón + para crear el producto.</div>';
    } else {
      panel.innerHTML = resultados.map(function (p) {
        const partes = [p.nombre];
        if (p.concentracion) partes.push(p.concentracion);
        if (p.forma) partes.push(p.forma);
        const nombreCompleto = partes.join(' ');
        const unidad = p.unidad ? ' · ' + p.unidad : '';
        const precio = p.precio ? ' · $' + Number(p.precio).toFixed(0) : '';
        const rs = p.registro ? ' · RS: ' + p.registro : ' · ⚠ SIN RS';
        return '<div class="resultado-item" data-id="' + p.id + '"'
             + ' data-codigo="' + escaparHTML(p.codigo) + '"'
             + ' data-nombre="' + escaparHTML(p.nombre) + '"'
             + ' data-concentracion="' + escaparHTML(p.concentracion) + '"'
             + ' data-laboratorio="' + escaparHTML(p.laboratorio) + '"'
             + ' data-forma="' + escaparHTML(p.forma) + '"'
             + ' data-unidad="' + escaparHTML(p.unidad) + '"'
             + ' data-precio="' + (p.precio || 0) + '"'
             + ' data-rs="' + escaparHTML(p.registro) + '"'
             + ' data-rs-vence="' + escaparHTML(p.registro_vence) + '"'
             + ' data-vence="' + (p.maneja_vencimiento ? '1' : '0') + '"'
             + ' data-frio="' + (p.cadena_frio ? '1' : '0') + '"'
             + ' data-control="' + (p.control_especial ? '1' : '0') + '"'
             + ' data-iva="' + (p.iva || 0) + '"'                    // IVA de la ficha (versión 1.1.6)
             + ' data-ultimo-costo="' + (p.ultimo_costo || '') + '"'  // costo de la compra anterior (1.1.17)
             // presentaciones codificadas (así un nombre con comillas no rompe el HTML)
             + ' data-pres="' + encodeURIComponent(JSON.stringify(p.presentaciones || [])) + '">'
             + '<div class="resultado-codigo">' + escaparHTML(p.codigo) + '</div>'
             + '<div class="resultado-info">'
             +   '<div class="resultado-nombre">' + escaparHTML(nombreCompleto) + '</div>'
             +   '<div class="resultado-detalle">' + escaparHTML(unidad + precio + rs) + '</div>'
             + '</div>'
             // El laboratorio, bien visible a la derecha (base.html → chipLaboratorio)
             + window.chipLaboratorio(p.laboratorio)
             + '</div>';
      }).join('');
    }
    posicionarPanel(input);
    panel.classList.remove('panel-resultados-oculto');
    panel.classList.add('panel-resultados');
  }

  let timeoutBusqueda = null;

  async function buscarProductos(input, q) {
    try {
      const resp = await fetch('/recepciones/api/buscar-productos?q=' + encodeURIComponent(q));
      const json = await resp.json();
      if (input !== inputActivo) return;
      if (json.ok) mostrarResultados(input, json.resultados);
    } catch (e) { /* silencio */ }
  }

  async function buscarBarras(input, codigo) {
    try {
      const resp = await fetch('/recepciones/api/buscar-barras?codigo=' + encodeURIComponent(codigo));
      const json = await resp.json();
      if (json.ok && json.producto) {
        const wrap = input.closest('.buscar-producto-wrap');
        // Si escanearon el código de la CAJA, la línea queda "viene en Caja"
        seleccionarProducto(wrap, json.producto, json.presentacion_id);
        const tr = wrap.closest('tr');
        tr.querySelector('input[name="linea_cantidad_recibida"]').focus();
      } else if (json.desactivado && window.avisar) {
        // 1.1.21: el código es de un producto DESACTIVADO: se avisa (si no, parecería que no existe)
        window.avisar(json.error, 'error');
        buscarProductos(input, codigo);
      } else {
        buscarProductos(input, codigo);
      }
    } catch (e) { /* silencio */ }
  }

  body.addEventListener('input', function (e) {
    if (!e.target.classList.contains('buscar-producto')) return;
    const input = e.target;
    inputActivo = input;
    const q = input.value.trim();
    if (q.length < 3) { ocultarPanel(); return; }
    clearTimeout(timeoutBusqueda);
    timeoutBusqueda = setTimeout(function () {
      if (/^\d{8,}$/.test(q)) buscarBarras(input, q);
      else buscarProductos(input, q);
    }, 220);
  });

  body.addEventListener('keydown', function (e) {
    if (!e.target.classList.contains('buscar-producto')) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const input = e.target;
      const q = input.value.trim();
      if (!q) return;
      if (/^\d{8,}$/.test(q)) buscarBarras(input, q);
      else {
        const primero = panel.querySelector('.resultado-item');
        if (primero) primero.click();
      }
    } else if (e.key === 'Escape') {
      ocultarPanel();
    }
  });

  body.addEventListener('focusin', function (e) {
    if (!e.target.classList.contains('buscar-producto')) return;
    inputActivo = e.target;
    const q = e.target.value.trim();
    if (q.length >= 3) buscarProductos(e.target, q);
  });

  body.addEventListener('focusout', function (e) {
    if (!e.target.classList.contains('buscar-producto')) return;
    setTimeout(function () {
      if (document.activeElement === panel || panel.contains(document.activeElement)) return;
      ocultarPanel();
    }, 180);
  });

  panel.addEventListener('mousedown', function (e) { e.preventDefault(); });

  panel.addEventListener('click', function (e) {
    const item = e.target.closest('.resultado-item');
    if (!item || !inputActivo) return;
    const wrap = inputActivo.closest('.buscar-producto-wrap');
    const p = {
      id: item.dataset.id,
      codigo: item.dataset.codigo,
      nombre: item.dataset.nombre,
      concentracion: item.dataset.concentracion,
      laboratorio: item.dataset.laboratorio,
      forma: item.dataset.forma,
      unidad: item.dataset.unidad,
      precio: parseFloat(item.dataset.precio) || 0,
      registro: item.dataset.rs,
      registro_vence: item.dataset.rsVence,
      maneja_vencimiento: item.dataset.vence === '1' ? 1 : 0,
      cadena_frio: item.dataset.frio === '1' ? 1 : 0,
      control_especial: item.dataset.control === '1' ? 1 : 0,
      iva: parseFloat(item.dataset.iva) || 0,
      ultimo_costo: parseFloat(item.dataset.ultimoCosto) || 0,
      presentaciones: JSON.parse(decodeURIComponent(item.dataset.pres || '%5B%5D')),
    };
    seleccionarProducto(wrap, p);
    const tr = wrap.closest('tr');
    tr.querySelector('input[name="linea_cantidad_recibida"]').focus();
  });

  document.getElementById('btn-agregar-linea').addEventListener('click', function () {
    const primera = body.querySelector('tr.linea');
    const nueva = primera.cloneNode(true);
    nueva.querySelectorAll('input').forEach(function (i) {
      i.value = '';
      if (i.dataset) {
        i.dataset.rs = '';
        i.dataset.rsVence = '';
        i.dataset.vence = '';
        i.dataset.frio = '';
        i.dataset.control = '';
        i.dataset.ultimoCosto = '';
        i.dataset.precio = '';
        i.dataset.unidad = '';
      }
      i.required = false;          // se vuelven obligatorios al escoger el producto (ajustarRequeridos)
    });
    nueva.querySelectorAll('select').forEach(function (s) { s.selectedIndex = 0; });
    // El total de la línea copiada no aplica a la nueva (queda en blanco hasta escribir)
    nueva.querySelectorAll('.linea-total-txt').forEach(function (t) { t.textContent = ''; });
    nueva.querySelectorAll('.linea-costo-cambio').forEach(function (t) { t.hidden = true; t.textContent = ''; });
    // "Viene en" vuelve a quedar vacío hasta escoger el producto
    const selPres = nueva.querySelector('.linea-pres');
    if (selPres) selPres.innerHTML = '<option value="" data-factor="1">—</option>';
    const eq = nueva.querySelector('.linea-equivale');
    if (eq) eq.textContent = '';
    const otroNuevo = nueva.querySelector('.linea-otro');
    if (otroNuevo) { otroNuevo.hidden = true; otroNuevo.required = false; }
    const hint = nueva.querySelector('.hint-rs');
    if (hint) { hint.textContent = 'RS: —'; hint.classList.remove('sin-rs'); }
    const temp = nueva.querySelector('.input-temp-ingreso');
    if (temp) { temp.style.display = 'none'; temp.value = ''; }
    body.appendChild(nueva);
    ajustarRequeridos(nueva);
    nueva.querySelector('.buscar-producto').focus();
  });

  body.addEventListener('click', function (e) {
    if (e.target.classList.contains('btn-quitar-linea')) {
      if (body.querySelectorAll('tr.linea').length === 1) {
        window.avisar('Debes dejar al menos una línea.', 'error');
        return;
      }
      e.target.closest('tr').remove();
    }
  });

  body.querySelectorAll('tr.linea').forEach(ajustarRequeridos);

  // ===== Mensajes claros cuando falta cantidad, UdM o costo (versión 1.1.3) =====
  // El navegador revisa los campos "required" y "min" antes de enviar. Aquí se
  // cambia su mensaje (que puede salir en inglés) por uno en español.
  // "true" al final = escuchar en la fase de captura, porque "invalid" no sube.
  body.addEventListener('invalid', function (e) {
    const c = e.target;
    if (c.name === 'linea_cantidad_recibida') c.setCustomValidity('Escribe la cantidad recibida (mayor a 0).');
    else if (c.name === 'linea_costo') c.setCustomValidity('Escribe el costo por UdM (mayor a 0).');
    else if (c.name === 'linea_presentacion') c.setCustomValidity('Escoge en qué unidad llegó (UdM).');
    else if (c.name === 'linea_lote') c.setCustomValidity('Este producto maneja vencimiento: escribe el lote.');
  }, true);
  // En cuanto la persona corrige, se borra el mensaje para que el navegador vuelva a revisar
  body.addEventListener('input', function (e) {
    if (['linea_cantidad_recibida', 'linea_costo', 'linea_presentacion', 'linea_lote'].indexOf(e.target.name) >= 0) {
      e.target.setCustomValidity('');
    }
  });
  body.addEventListener('change', function (e) {
    if (e.target.name === 'linea_presentacion') e.target.setCustomValidity('');
  });

  // ===== No perder la recepción por accidente (versión 1.1.3) =====
  // Si ya se escribió algo y se intenta salir de la página (menú, cerrar la
  // ventana, recargar), el navegador pregunta "¿Salir del sitio?" antes.
  // Al darle Guardar (submit) ya no pregunta, porque ahí sí se quiere salir.
  const formRecepcion = document.querySelector('form.form-tabs');
  let hayCambios = false;

  // ===== GUARDADO AUTOMÁTICO (versión 1.1.9, pedido de Fernando) =====
  // Como en el conteo de inventario: mientras se recibe, la recepción se guarda
  // SOLA como "abierta" (sin confirmar), 3 segundos después del último cambio.
  // Así nada se pierde si se cierra la ventana o se va la luz, y en Recepciones
  // aparece con «Continuar recibiendo». Solo se cierra con «Confirmar recepción».
  //   - Se manda TODO el formulario a /recepciones/api/borrador (menos la foto).
  //   - La primera vez el programa contesta el número de la recepción abierta
  //     (espera_id) y se guarda en el campo oculto: las siguientes la actualizan.
  //   - Al salir de la página con cambios sin guardar se manda con sendBeacon
  //     (un envío que el navegador termina aunque la página ya se esté cerrando).
  if (formRecepcion) {
    const estado = document.getElementById('borrador-estado');
    const campoEspera = formRecepcion.querySelector('input[name="espera_id"]');
    let temporizador = null;
    let guardando = false;
    let confirmando = false;            // ya se le dio Confirmar: no guardar más borradores
    let fallo = false;                  // el último guardado automático no se pudo hacer

    function datosBorrador() {
      const fd = new FormData(formRecepcion);
      fd.delete('foto');                // la foto de la factura solo se sube al confirmar
      fd.delete('accion');
      return fd;
    }
    async function guardarBorrador() {
      temporizador = null;
      if (confirmando) return;
      if (guardando) { programar(); return; }     // hay uno en camino: se intenta después
      guardando = true;
      hayCambios = false;
      if (estado) estado.textContent = 'Guardando…';
      try {
        const r = await fetch('/recepciones/api/borrador', {
          method: 'POST', body: datosBorrador(), credentials: 'same-origin' });
        const j = await r.json();
        fallo = false;
        if (j.ok && j.espera_id) {
          campoEspera.value = j.espera_id;
          if (estado) estado.textContent = '✔ Guardado automáticamente ' + j.hora;
        } else if (estado) {
          estado.textContent = j.confirmada ? 'Esta recepción ya se confirmó.' : '';
        }
      } catch (err) {
        hayCambios = true;              // no se pudo: se reintenta con el próximo cambio
        fallo = true;
        if (estado) estado.textContent = '⚠ No se pudo guardar (¿sin conexión?). Se reintenta solo.';
      } finally {
        guardando = false;
      }
    }
    function programar() {
      if (confirmando) return;
      hayCambios = true;
      if (estado && !guardando) estado.textContent = 'Cambios sin guardar…';
      clearTimeout(temporizador);
      temporizador = setTimeout(guardarBorrador, 3000);
    }
    function esCampoFoto(e) { return e.target && e.target.type === 'file'; }
    formRecepcion.addEventListener('input', function (e) { if (!esCampoFoto(e)) programar(); });
    formRecepcion.addEventListener('change', function (e) { if (!esCampoFoto(e)) programar(); });
    // Las líneas que se quitan con la ✕ también cuentan como cambio
    formRecepcion.addEventListener('click', function (e) {
      if (e.target.closest('.btn-quitar-linea')) setTimeout(programar, 0);
    });
    formRecepcion.addEventListener('submit', function (e) {
      // Si salió la pregunta «¿Confirmar…?» (base.html), este primer envío se detuvo:
      // no se hace nada hasta que digan que sí (ahí el formulario se envía otra vez).
      if (e.defaultPrevented) return;
      clearTimeout(temporizador);
      hayCambios = false;
      // «Confirmar recepción» (el botón sin name="accion"): de aquí en adelante no más borradores
      if (!(e.submitter && e.submitter.name === 'accion')) confirmando = true;
    });
    // Si el guardado automático está FALLANDO (sin conexión) y se intenta salir,
    // el navegador pregunta «¿Salir del sitio?» para no perder lo escrito.
    window.addEventListener('beforeunload', function (e) {
      if (!(hayCambios && fallo && !confirmando)) return;
      e.preventDefault();
      e.returnValue = '';               // así lo piden los navegadores para mostrar la pregunta
    });
    // Al salir (cerrar, recargar, ir a otro menú) con cambios sin guardar: se mandan
    window.addEventListener('pagehide', function () {
      if (hayCambios && !confirmando && navigator.sendBeacon) {
        navigator.sendBeacon('/recepciones/api/borrador', datosBorrador());
      }
    });
  }

  // ===== MODAL alta rápida =====
  const modal = document.getElementById('modal-producto');
  const npNombre = document.getElementById('np-nombre');
  const npCodigo = document.getElementById('np-codigo');
  const npBarras = document.getElementById('np-barras');
  // El lector de código de barras termina con Enter: aquí ese Enter solo
  // pasa al campo siguiente (si no, podría parecer que "no hizo nada").
  npBarras.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); npCodigo.focus(); }
  });
  const npConcentracion = document.getElementById('np-concentracion');
  const npLaboratorio = document.getElementById('np-laboratorio');
  const npRegistro = document.getElementById('np-registro');
  const npRegistroVence = document.getElementById('np-registro-vence');
  const npPrecio = document.getElementById('np-precio');
  const npUnidad = document.getElementById('np-unidad');
  const npTrae = document.getElementById('np-trae');
  const npSuelto = document.getElementById('np-suelto');
  // Unidad de venta que trae varias (Sello x 10): pedir cuántas trae y si se vende suelto
  function npAjustarVenta(sugerir) {
    const opt = npUnidad.options[npUnidad.selectedIndex];
    const cantidad = opt ? window.cantidadDeUnidad(opt.textContent.trim(), opt.dataset.cantidad) : 1;
    const nombre = opt ? opt.textContent.trim() : '';
    const esUnidad = nombre.toLowerCase() === 'unidad';
    if (sugerir) npTrae.value = cantidad > 1 ? cantidad : '';
    // Un "Sobre" sin número también puede traer varias: se deja escribir
    document.getElementById('np-campo-trae').hidden = esUnidad;
    const trae = parseFloat((npTrae.value || '').replace(',', '.')) || 0;
    document.getElementById('np-campo-suelto').hidden = !(trae > 1);
    document.getElementById('np-etiqueta-precio').textContent = 'Precio de 1 ' + (nombre || 'unidad');
    const t = (npPrecio.value || '').trim();
    const precio = parseFloat((/^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t).replace(',', '.')) || 0;
    document.getElementById('np-precio-suelto').textContent = trae > 1 && precio > 0
      ? '(1 unidad = $' + Math.round(precio / trae).toLocaleString('es-CO') + ')' : '';
  }
  npUnidad.addEventListener('change', function () { npAjustarVenta(true); });
  npTrae.addEventListener('input', function () { npAjustarVenta(false); });
  npPrecio.addEventListener('input', function () { npAjustarVenta(false); });
  const npManejaVence = document.getElementById('np-maneja-vence');
  const npFormula = document.getElementById('np-formula');
  const npFrio = document.getElementById('np-frio');
  const npControl = document.getElementById('np-control');
  const npError = document.getElementById('np-error');
  const npGuardar = document.getElementById('np-guardar');
  const npCancelar = document.getElementById('np-cancelar');
  const npNuevoLab = document.getElementById('np-nuevo-lab');

  // ===== FOTO DEL PRODUCTO en "Nuevo producto" (versión 1.1.8) =====
  // fotoRapida('np-foto') prepara uno de los cuadritos de foto de las ventanas:
  //   - al escoger un archivo, se ve de una vez (URL.createObjectURL = vista previa
  //     del archivo que está en el computador, antes de subirlo);
  //   - "Quitar foto" la quita (si ya tenía una guardada, se borra al darle Guardar);
  //   - agregarA(datos) mete la foto (o la orden de quitarla) en lo que se envía.
  function fotoRapida(id) {
    const caja = document.getElementById(id);
    const img = caja.querySelector('img');
    const vacia = caja.querySelector('.foto-rapida-vacia');
    const archivo = caja.querySelector('input[type="file"]');
    const quitar = caja.querySelector('.foto-quitar');
    let borrar = false;          // true = quitar la foto que ya tenía guardada
    let vistaPrevia = null;
    function mostrar(src) {
      img.hidden = !src;
      if (src) img.src = src; else img.removeAttribute('src');
      vacia.hidden = !!src;
      quitar.hidden = !src;
    }
    archivo.addEventListener('change', function () {
      const f = archivo.files[0];
      if (!f) return;
      if (vistaPrevia) URL.revokeObjectURL(vistaPrevia);   // libera la vista previa anterior
      vistaPrevia = URL.createObjectURL(f);
      borrar = false;
      mostrar(vistaPrevia);
    });
    quitar.addEventListener('click', function () {
      archivo.value = '';
      borrar = true;
      mostrar('');
    });
    return {
      // Al abrir la ventana: muestra la foto que ya tiene (o ninguna)
      reiniciar: function (src) { archivo.value = ''; borrar = false; mostrar(src || ''); },
      agregarA: function (datos) {
        if (archivo.files[0]) datos.append('imagen', archivo.files[0]);
        else if (borrar) datos.append('imagen_accion', 'eliminar');
      },
    };
  }
  const fotoNP = fotoRapida('np-foto');      // ventana "Nuevo producto"

  let wrapOrigen = null;

  body.addEventListener('click', function (e) {
    if (e.target.classList.contains('btn-nuevo-producto')) {
      wrapOrigen = e.target.closest('.buscar-producto-wrap');
      npNombre.value = '';
      npCodigo.value = '';
      npBarras.value = '';
      // Si en el buscador de la línea se escaneó un código que no existe,
      // se pasa de una vez al campo "Código de barras" del producto nuevo
      const buscado = wrapOrigen ? wrapOrigen.querySelector('.buscar-producto') : null;
      if (buscado && /^\d{6,14}$/.test(buscado.value.trim())) npBarras.value = buscado.value.trim();
      npConcentracion.value = '';
      npLaboratorio.value = '';
      npRegistro.value = '';
      npRegistroVence.value = '';
      npPrecio.value = '';
      npTrae.value = '';
      npSuelto.checked = true;
      npAjustarVenta(true);
      npFormula.checked = false;
      npFrio.checked = false;
      npControl.checked = false;
      npManejaVence.checked = true;
      fotoNP.reiniciar('');                    // sin foto (versión 1.1.8)
      npError.style.display = 'none';
      refrescarLaboratorios();                 // por si crearon laboratorios después de abrir la página
      modal.classList.remove('modal-oculto');
      setTimeout(function () { npNombre.focus(); }, 50);
    }
  });

  function cerrarModal() { modal.classList.add('modal-oculto'); }

  npCancelar.addEventListener('click', cerrarModal);
  modal.addEventListener('click', function (e) { if (e.target === modal) cerrarModal(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !modal.classList.contains('modal-oculto')) cerrarModal();
  });

  // ===== "✎ Editar datos" de la línea (versión 1.1.17) =====
  // Antes abría la ventanita «Completar datos» (solo INVIMA, laboratorio...). Ahora abre la
  // MISMA ventana «Editar producto» del POS (static/js/editar_producto.js), con dos pestañas:
  // Venta (precios, códigos...) y Datos técnicos. Le pasamos el costo que llegó en ESTA línea
  // y el de la compra anterior, para el recuadro amarillo («subió 23 %... véndalo a $11.500»).
  body.addEventListener('click', function (e) {
    const btn = e.target.closest('.btn-tecnicos');
    if (!btn) return;
    const tr = btn.closest('tr');
    const hidden = tr.querySelector('.linea-producto-id');
    if (!hidden.value) return;
    const numero = (document.querySelector('input[name="numero"]') || {}).value || '';
    window.EditarProducto.abrir(+hidden.value, {
      recepcion: { numero: numero, costo: costoPorUnidad(tr), anterior: parseFloat(hidden.dataset.ultimoCosto) || 0 },
      textoGuardar: 'Guardar y volver a la recepción',
      alGuardar: function (id, p) {
        // La línea se actualiza: aviso de INVIMA (y frío / control) con lo que quedó guardado
        hidden.dataset.rs = p.registro_sanitario || '';
        hidden.dataset.rsVence = p.registro_vence || '';
        hidden.dataset.frio = p.cadena_frio ? '1' : '0';
        hidden.dataset.control = p.control_especial ? '1' : '0';
        actualizarHint(tr.querySelector('.buscar-producto-wrap'));
        ajustarRequeridos(tr);
      },
    });
  });

  // ===== LABORATORIOS: las dos listas de la página (versión 1.1.3) =====
  // «Nuevo producto» (np-laboratorio) y «Editar producto» (editar-laboratorio, versión 1.1.17)
  // tienen cada una su lista. Antes se llenaban UNA vez al abrir la página,
  // y no aparecían los laboratorios creados después (en otra pestaña, en
  // Catálogos o con el + del otro modal). Ahora:
  //   - agregarLaboratorio(): pone uno nuevo en LAS DOS listas;
  //   - refrescarLaboratorios(): pide la lista actual al programa al abrir el modal;
  //   - crearLaboratorio(): el botón + de cualquiera de los dos modales.
  function listasLab() {
    // (1.1.17: la segunda lista ahora es la de la ventana «Editar producto»)
    return [document.getElementById('np-laboratorio'), document.getElementById('editar-laboratorio')]
      .filter(Boolean);
  }
  // Si se crea un laboratorio con el + de la ventana «Editar producto», que salga también aquí
  document.addEventListener('laboratorio-creado', function (e) {
    agregarLaboratorio(String(e.detail.id), e.detail.nombre);
  });
  function agregarLaboratorio(id, nombre) {
    listasLab().forEach(function (sel) {
      if (sel.querySelector('option[value="' + id + '"]')) return;     // ya está
      const op = document.createElement('option');
      op.value = id;
      op.textContent = nombre;
      // Se mete en orden alfabético (después de "— Sin dato —" / "— Seleccionar —")
      window.insertarOrdenado(sel, op, false);
    });
  }
  async function refrescarLaboratorios() {
    try {
      const r = await fetch('/admin/catalogos/laboratorio/api/lista', { credentials: 'same-origin' });
      const j = await r.json();
      if (j.ok) j.items.forEach(function (l) { agregarLaboratorio(String(l.id), l.nombre); });
    } catch (e) { /* sin conexión: se queda con la lista que ya tenía */ }
  }
  async function crearLaboratorio(sel) {
    // Ventana propia del programa (static/js/ui.js) en vez de prompt()
    const resp0 = await window.pedirDatos({
      titulo: 'Nuevo laboratorio',
      campos: [{ nombre: 'nombre', etiqueta: 'Nombre del laboratorio', minimo: 2, maximo: 120 }],
      textoAceptar: 'Crear',
    });
    if (!resp0) return;
    const datos = new FormData();
    datos.append('nombre', resp0.nombre.trim());
    datos.append('_csrf', csrfToken);
    try {
      const resp = await fetch('/admin/catalogos/laboratorio/api/crear', {
        method: 'POST', body: datos, credentials: 'same-origin',
      });
      if (resp.status === 403) {
        window.avisar('Solo el administrador o el director técnico pueden crear laboratorios.', 'error');
        return;
      }
      const json = await resp.json();
      if (!json.ok) { window.avisar('Error: ' + (json.error || 'no se pudo crear.'), 'error'); return; }
      agregarLaboratorio(String(json.id), json.nombre);    // queda en las dos listas
      sel.value = String(json.id);                          // y escogido en la que se usó
      window.avisar(json.existente ? 'Ese laboratorio ya existía: quedó escogido.' : 'Laboratorio creado.', 'ok');
    } catch (e) {
      window.avisar('Error de conexión: ' + e.message, 'error');
    }
  }
  npNuevoLab.addEventListener('click', function () { crearLaboratorio(npLaboratorio); });

  npGuardar.addEventListener('click', async function () {
    const nombre = npNombre.value.trim();
    if (!nombre) { npError.textContent = 'El nombre es obligatorio.'; npError.style.display = 'block'; return; }
    // El laboratorio o marca es opcional desde la versión 1.1.6
    if ((npFrio.checked || npControl.checked) && !npRegistro.value.trim()) {
      npError.textContent = 'Cadena de frío o control especial exige registro INVIMA.';
      npError.style.display = 'block';
      return;
    }

    const datos = new FormData();
    datos.append('_csrf', csrfToken);
    datos.append('nombre', nombre);
    datos.append('codigo', npCodigo.value.trim());
    datos.append('codigo_barras', npBarras.value.trim());
    datos.append('concentracion', npConcentracion.value.trim());
    datos.append('laboratorio_id', npLaboratorio.value);
    datos.append('registro_sanitario', npRegistro.value.trim());
    datos.append('registro_vence', npRegistroVence.value);
    datos.append('precio_venta', npPrecio.value || '0');
    datos.append('venta_unidad_id', npUnidad.value);
    datos.append('venta_trae', npTrae.value);
    if (npSuelto.checked) datos.append('vende_suelto', '1');
    if (npManejaVence.checked) datos.append('maneja_vencimiento', '1');
    if (npFormula.checked) datos.append('requiere_formula', '1');
    if (npFrio.checked) datos.append('cadena_frio', '1');
    if (npControl.checked) datos.append('control_especial', '1');
    fotoNP.agregarA(datos);                    // la foto, si escogieron una (versión 1.1.8)

    npGuardar.disabled = true;
    npGuardar.textContent = 'Creando…';
    npError.style.display = 'none';

    try {
      const resp = await fetch('/recepciones/api/crear-producto', {
        method: 'POST', body: datos, credentials: 'same-origin',
      });
      const json = await resp.json();
      if (!json.ok) {
        npError.textContent = json.error || 'No se pudo crear.';
        npError.style.display = 'block';
        return;
      }
      const wrap = wrapOrigen;
      const p = {
        id: json.id,
        codigo: json.codigo,
        nombre: json.nombre,
        concentracion: json.concentracion || '',
        laboratorio: json.laboratorio || '',
        registro: json.registro_sanitario || '',
        registro_vence: '',
        maneja_vencimiento: json.maneja_vencimiento || 0,
        cadena_frio: json.cadena_frio || 0,
        control_especial: json.control_especial || 0,
        presentaciones: json.presentaciones || [],
        unidad: json.unidad || '',
      };
      seleccionarProducto(wrap, p);
      cerrarModal();
      if (json.aviso) window.avisar(json.aviso, 'error');   // ej. la foto pesaba mucho
    } catch (e) {
      npError.textContent = 'Error de conexión: ' + e.message;
      npError.style.display = 'block';
    } finally {
      npGuardar.disabled = false;
      npGuardar.textContent = 'Guardar';
    }
  });

    // ===== Totales de la recepción =====
  // Casilla «Los costos de esta factura ya incluyen el IVA» (versión 1.1.6)
  // ===== Pago de la factura (versión 1.1.7) =====
  // Al escoger el proveedor, la fecha de vencimiento = hoy + su plazo (días). Si su plazo
  // es 0 (de contado), se marca "De contado". Solo se ve el campo de la opción escogida.
  (function () {
    const selProv = document.querySelector('select[name="proveedor_id"]');
    const vence = document.getElementById('pago-vence');
    const modos = document.querySelectorAll('input[name="pago_modo"]');
    const campoVence = document.getElementById('pago-campo-vence');
    const campoOrigen = document.getElementById('pago-campo-origen');
    if (!selProv || !vence) return;
    function mostrar() {
      const modo = (document.querySelector('input[name="pago_modo"]:checked') || {}).value;
      campoVence.hidden = modo !== 'credito';
      campoOrigen.hidden = modo !== 'contado';
      vence.required = modo === 'credito';
      campoOrigen.querySelector('select').required = modo === 'contado';
    }
    function porProveedor(cambio) {
      const opt = selProv.options[selProv.selectedIndex];
      const plazo = parseInt((opt && opt.dataset.plazo) || '0', 10);
      if (!opt || !opt.value) return;
      const d = new Date();
      d.setDate(d.getDate() + (plazo || 30));
      if (cambio || !vence.value) vence.value = d.toISOString().slice(0, 10);
      if (cambio) {
        document.querySelector('input[name="pago_modo"][value="' + (plazo > 0 ? 'credito' : 'contado') + '"]').checked = true;
      }
      mostrar();
    }
    selProv.addEventListener('change', function () { porProveedor(true); });
    modos.forEach(function (r) { r.addEventListener('change', mostrar); });
    porProveedor(false);
    mostrar();
  })();

  const $incluyeIva = document.getElementById('precios-con-iva');
  if ($incluyeIva) $incluyeIva.addEventListener('change', () => recalcularTotales());

  // ===== COSTO POR UNIDAD de una línea (versión 1.1.17) =====
  // Igual que lo guarda el programa (recepciones.py, «costo_unitario»): el costo de UNA
  // unidad de inventario (una tableta, un frasco), con IVA si la droguería no declara IVA
  // y sin IVA si sí lo declara. Ej.: Caja x 10 a $20.000 → $2.000 la unidad.
  function costoPorUnidad(tr) {
    const escrito = parseFloat(tr.querySelector('input[name="linea_costo"]').value) || 0;
    const tasa = (parseFloat((tr.querySelector('.linea-iva') || {}).value) || 0) / 100;
    const incluyeIva = $incluyeIva && $incluyeIva.checked;
    const sinIva = incluyeIva ? escrito / (1 + tasa) : escrito;
    const costo = DECLARA_IVA ? sinIva : sinIva * (1 + tasa);
    return costo / (factorLinea(tr) || 1);
  }

  // Debajo del costo: «▲ subió 23 %» (naranja) o «▼ bajó 7 %» (verde) frente a la compra
  // anterior. Si es igual (menos de 1 %) o es la primera compra, no sale nada.
  function marcarCambioCosto(tr) {
    const tag = tr.querySelector('.linea-costo-cambio');
    const hidden = tr.querySelector('.linea-producto-id');
    if (!tag || !hidden) return;
    const anterior = parseFloat(hidden.dataset.ultimoCosto) || 0;
    const ahora = costoPorUnidad(tr);
    // Versión 1.1.21 (caso del bisoprolol): ¿el costo parece el de una CAJA entera?
    // Llegaron 2 cajas x 30 pero «Viene en» quedó en Tableta: cada tableta «costaría» lo
    // de una caja. Se nota porque saldría MÁS CARA que su precio de venta, o 5 veces más
    // cara que la compra anterior. Entonces se avisa en rojo, antes de guardar.
    const precio = parseFloat(hidden.dataset.precio) || 0;
    const unidad = (hidden.dataset.unidad || 'unidad').toLowerCase();
    if (hidden.value && ahora > 0 && ((precio > 0 && ahora > precio) || (anterior > 0 && ahora > anterior * 5))) {
      tag.hidden = false;
      tag.className = 'linea-costo-cambio alerta';
      tag.textContent = '⚠️ ¿Llegó en caja? Revise «Viene en»';
      tag.title = 'Así, cada ' + unidad + ' costaría $' + Math.round(ahora).toLocaleString('es-CO') +
        (precio > 0 ? ' y se vende a $' + Math.round(precio).toLocaleString('es-CO') : '') +
        (anterior > 0 ? ' (la compra anterior fue a $' + Math.round(anterior).toLocaleString('es-CO') + ')' : '') +
        '. Si llegó en caja o sobre, escoja esa presentación en «Viene en».';
      return;
    }
    const cambio = anterior > 0 && ahora > 0 ? (ahora - anterior) / anterior * 100 : 0;
    if (!hidden.value || Math.abs(cambio) < 1) { tag.hidden = true; tag.textContent = ''; return; }
    tag.hidden = false;
    tag.className = 'linea-costo-cambio ' + (cambio > 0 ? 'sube' : 'baja');
    tag.textContent = (cambio > 0 ? '▲ subió ' : '▼ bajó ') + Math.abs(cambio).toFixed(0) + ' %';
    tag.title = 'La compra anterior fue a $' + Math.round(anterior).toLocaleString('es-CO') +
      ' la unidad; esta, a $' + Math.round(ahora).toLocaleString('es-CO') + '.';
  }

  function recalcularTotales() {
    let unidades = 0;
    let valor = 0;
    let subtotal = 0;
    let ivaTotal = 0;
    let lineas = 0;
    body.querySelectorAll('tr.linea').forEach(function (tr) {
      const cant = parseFloat(tr.querySelector('input[name="linea_cantidad_recibida"]').value) || 0;
      const costo = parseFloat(tr.querySelector('input[name="linea_costo"]').value) || 0;
      // IVA de la línea (versión 1.1.6). Si la casilla «ya incluyen IVA» está marcada,
      // el costo escrito YA trae el IVA: se saca de adentro. Si no, se suma.
      //   sin incluir: 4 × $10.000 = $40.000 + IVA 19 % ($7.600) = $47.600
      //   incluido:    4 × $11.900 = $47.600 (de los cuales $7.600 son IVA)
      const tasa = (parseFloat((tr.querySelector('.linea-iva') || {}).value) || 0) / 100;
      const incluyeIva = $incluyeIva && $incluyeIva.checked;
      const bruto = cant * costo;
      const sinIva = incluyeIva ? bruto / (1 + tasa) : bruto;
      const ivaLinea = sinIva * tasa;
      const fmt = (x) => '$' + x.toLocaleString('es-CO', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
      // Importe de ESTA línea, en su propia columna (versión 1.1.7). Con IVA incluido;
      // al pasar el mouse por encima dice cuánto de eso es IVA.
      const txt = tr.querySelector('.linea-total-txt');
      if (txt) {
        txt.textContent = cant > 0 && costo > 0 ? fmt(sinIva + ivaLinea) : '';
        txt.title = ivaLinea > 0 ? 'Sin IVA ' + fmt(sinIva) + ' + IVA ' + fmt(ivaLinea) : 'Sin IVA';
      }
      marcarCambioCosto(tr);                  // «▲ subió 23 %» (versión 1.1.17)
      const hidden = tr.querySelector('.linea-producto-id');
      if (!hidden || !hidden.value) return;
      unidades += cant * factorLinea(tr);     // en unidades de inventario (3 cajas x 100 = 300)
      subtotal += sinIva;                     // el costo es por presentación (por caja)
      ivaTotal += ivaLinea;
      valor += sinIva + ivaLinea;
      lineas += 1;
    });
    document.getElementById('total-lineas').textContent = lineas;
    // Con coma decimal y sin ceros de más: 300 → «300», 2,5 → «2,5» (versión 1.1.14; antes «300.00»)
    document.getElementById('total-unidades').textContent = String(+unidades.toFixed(2)).replace('.', ',');
    const pesos0 = (x) => '$' + x.toLocaleString('es-CO', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
    document.getElementById('total-subtotal').textContent = pesos0(subtotal);
    document.getElementById('total-iva').textContent = pesos0(ivaTotal);
    document.getElementById('total-valor').textContent = pesos0(valor);
  }

  // Recalcular cuando cambia cualquier cantidad o costo
  body.addEventListener('input', function (e) {
    if (e.target.name === 'linea_cantidad_recibida' || e.target.name === 'linea_costo' ||
        e.target.name === 'linea_factor_otro') {
      recalcularTotales();
      equivalenciaLinea(e.target.closest('tr'));
    }
  });

  // Al cambiar "Viene en" (Tableta / Caja x 100): recalcular totales y la equivalencia
  body.addEventListener('change', function (e) {
    // Cambió el IVA de una línea (versión 1.1.6): recalcular el total y el costo por unidad
    if (e.target.classList.contains('linea-iva')) {
      recalcularTotales();
      equivalenciaLinea(e.target.closest('tr'));
      return;
    }
    if (e.target.classList.contains('linea-pres')) {
      if (e.target.value === 'nueva') { crearUnidadDesdeLinea(e.target); return; }
      e.target.dataset.anterior = e.target.value;
      recalcularTotales();
      equivalenciaLinea(e.target.closest('tr'));
    }
  });
  // Filas que vienen ya llenas (cuando el servidor devolvió un error)
  body.querySelectorAll('tr.linea').forEach(function (tr) {
    const sel = tr.querySelector('.linea-pres');
    if (sel && sel.options.length) {
      prepararSelector(sel);
      completarUnidades(sel);
      if (sel.dataset.actual) sel.value = sel.dataset.actual;      // ej. "u12" (CAJA X 12)
      if (sel.selectedIndex < 0) sel.selectedIndex = 0;
      sel.dataset.anterior = sel.value;
    }
    equivalenciaLinea(tr);
  });

  // Recalcular al agregar/quitar líneas
  document.getElementById('btn-agregar-linea').addEventListener('click', recalcularTotales);
  body.addEventListener('click', function (e) {
    if (e.target.classList.contains('btn-quitar-linea')) {
      setTimeout(recalcularTotales, 50);
    }
  });

  // Recalcular al seleccionar producto (por si el navegador ya tiene valores)
  const _seleccionarOrig = seleccionarProducto;
  // Al agregar nueva línea también recalcular
  setTimeout(recalcularTotales, 100);

})();

// Versión 1.1.14: el «Motivo» va debajo del Resultado y solo se ve si NO es «Aceptado»
// (así la línea cabe en la pantalla). Si escogen Cuarentena o Rechazado, aparece y queda listo.
document.addEventListener('change', function (e) {
  if (!e.target.matches('select[name="linea_resultado"]')) return;
  const motivo = e.target.parentElement.querySelector('.linea-motivo');
  if (!motivo) return;
  motivo.hidden = e.target.value === 'aceptado' && !motivo.value;
  if (!motivo.hidden) motivo.focus();
});
