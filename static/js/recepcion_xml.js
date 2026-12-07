/* CARGAR FACTURA ELECTRÓNICA — paso «Revisar» (versión 1.1.24). Ver app/recepciones_xml.py.
 *
 * En cada línea de la factura que NO se emparejó sola (en rojo), se escribe o escanea
 * el producto de la droguería: se busca con el mismo buscador de la recepción
 * (/recepciones/api/buscar-productos) y al tocar un resultado:
 *   - se guarda su id en el campo escondido «producto_N»,
 *   - se llena «Llega en» con sus presentaciones (Unidad, Caja x 30...),
 *   - la fila pasa a verde.
 * «cambiar» permite escoger otro en una fila que ya estaba emparejada.
 * «Omitir» deja la fila gris (no pasa a la recepción).
 *
 * Versión 1.1.25:
 *   - «¿Es alguno de estos?»: botones con los productos más parecidos (los arma el
 *     servidor, app/factura_ficha.sugerir). Tocar uno = escogerlo.
 *   - «➕ No existe: crear este producto»: abre la ventana #modal-crear YA LLENA con lo
 *     que se entendió de la factura (data-ficha) y, al guardar, el producto nuevo queda
 *     escogido en la línea, en la presentación en que llegó (ej. Caja x 30).
 */
(function () {
  'use strict';
  const form = document.getElementById('form-importar');
  if (!form) return;
  const URL_BUSCAR = form.dataset.urlBuscar;

  // Escribe texto en un elemento sin riesgo (nada de HTML de afuera)
  function texto(el, t) { el.textContent = t; return el; }

  // «Llega en»: las presentaciones del producto + «Otra caja…» (1.1.26).
  // Si la factura dice que trae varias (data-trae, ej. X12U → 12), se escoge la caja de
  // la ficha de ese tamaño, o «Otra caja» con 12 si la ficha no la tiene.
  function pintarPresentaciones(fila, presentaciones) {
    const sel = fila.querySelector('.imp-pres');
    sel.innerHTML = '';
    (presentaciones || [{ id: 0, nombre: '—', factor: 1 }]).forEach((o) => {
      const op = document.createElement('option');
      op.value = o.id;
      texto(op, o.nombre + (o.factor !== 1 ? ' (×' + o.factor + ')' : ''));
      sel.appendChild(op);
    });
    const otra = document.createElement('option');
    otra.value = 'otra';
    texto(otra, 'Otra caja…');
    sel.appendChild(otra);
    const trae = parseFloat(fila.querySelector('.imp-llega').dataset.trae) || 1;
    if (trae > 1) {
      const igual = (presentaciones || []).find((o) => o.factor === trae);
      if (igual) sel.value = igual.id;
      else { sel.value = 'otra'; fila.querySelector('.imp-factor').value = trae; }
    }
    mostrarFactor(fila);
  }
  function mostrarFactor(fila) {
    fila.querySelector('.imp-factor').hidden = fila.querySelector('.imp-pres').value !== 'otra';
  }

  function escoger(fila, p, presentacionId) {
    fila.querySelector('.imp-producto').value = p.id;
    texto(fila.querySelector('.imp-nombre'), p.codigo + ' · ' + p.nombre + ' ' + (p.concentracion || ''));
    fila.querySelector('.imp-escogido').hidden = false;
    fila.querySelector('.imp-buscar').hidden = true;
    fila.querySelector('.imp-resultados').innerHTML = '';
    pintarPresentaciones(fila, p.presentaciones);
    if (presentacionId !== undefined) fila.querySelector('.imp-pres').value = presentacionId;
    fila.classList.remove('falta');
    fila.classList.add('lista');
  }

  let espera = null;
  async function buscar(fila, q) {
    const caja = fila.querySelector('.imp-resultados');
    if (q.trim().length < 3) { caja.innerHTML = ''; return; }
    const r = await fetch(URL_BUSCAR + '?q=' + encodeURIComponent(q));
    const j = await r.json();
    caja.innerHTML = '';
    (j.resultados || []).slice(0, 8).forEach((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'imp-resultado';
      texto(b, p.codigo + ' · ' + p.nombre + ' ' + (p.concentracion || '') + (p.laboratorio ? ' — ' + p.laboratorio : ''));
      b.addEventListener('click', () => escoger(fila, p));
      caja.appendChild(b);
    });
    if (!caja.children.length) texto(caja, 'No se encontró. Créelo en Productos (o en la recepción con «+») y vuelva a buscar, u «Omitir».');
  }

  form.querySelectorAll('.importar-linea').forEach((fila) => {
    const campo = fila.querySelector('.imp-buscar-texto');
    campo.addEventListener('input', () => {
      clearTimeout(espera);
      espera = setTimeout(() => buscar(fila, campo.value), 250);
    });
    // Enter en el buscador no envía el formulario: escoge el primer resultado
    campo.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const primero = fila.querySelector('.imp-resultado');
      if (primero) primero.click();
    });
    fila.querySelector('.imp-cambiar').addEventListener('click', () => {
      fila.querySelector('.imp-buscar').hidden = false;
      campo.focus();
    });
    fila.querySelector('.imp-omitir').addEventListener('change', (e) => {
      fila.classList.toggle('omitida', e.target.checked);
    });
    if (fila.querySelector('.imp-omitir').checked) fila.classList.add('omitida');
    fila.querySelector('.imp-pres').addEventListener('change', () => {
      mostrarFactor(fila);
      if (fila.querySelector('.imp-pres').value === 'otra') fila.querySelector('.imp-factor').focus();
    });
    // 1.1.25: sugerencias (los datos del producto vienen en data-producto, en JSON)
    fila.querySelectorAll('.imp-sugerido').forEach((b) => {
      b.addEventListener('click', () => escoger(fila, JSON.parse(b.dataset.producto)));
    });
    const crear = fila.querySelector('.imp-crear');
    if (crear) crear.addEventListener('click', () => abrirCrear(fila, crear));
  });

  // ---------------- 1.1.25: VENTANA «CREAR PRODUCTO DESDE LA FACTURA» ----------------
  const modal = document.getElementById('modal-crear');
  const $ = (id) => document.getElementById(id);
  const pesos = (n) => '$' + Math.round(n).toLocaleString('es-CO');
  let filaCrear = null;
  let costo = 0;

  // Lo que dice al lado del precio cambia si se compra en caja o por unidad
  function pintarTrae() {
    const trae = parseFloat($('mc-trae').value) || 1;
    $('mc-campo-suelto').hidden = trae <= 1;
    texto($('mc-que'), trae > 1 ? ($('mc-presentacion').value || 'la caja') : 'cada unidad');
    texto($('mc-costo'), costo ? 'Costo en la factura: ' + pesos(costo) + ' sin IVA' : '');
  }

  function abrirCrear(fila, boton) {
    const f = JSON.parse(boton.dataset.ficha);
    filaCrear = fila;
    costo = f.costo || 0;
    texto($('mc-desc'), boton.dataset.descripcion);
    $('mc-nombre').value = f.nombre || '';
    $('mc-concentracion').value = f.concentracion || '';
    $('mc-forma').value = f.forma_id || '';
    $('mc-lab').value = f.laboratorio_id || '';
    $('mc-trae').value = f.trae || 1;
    $('mc-presentacion').value = f.presentacion || '';
    $('mc-suelto').checked = (f.trae || 1) > 1;
    $('mc-precio').value = '';
    $('mc-iva').value = String(f.iva || 0);
    $('mc-barras').value = f.codigo_barras || '';
    $('mc-registro').value = f.registro || '';
    $('mc-vence').checked = !!f.maneja_vencimiento;
    $('mc-error').hidden = true;
    pintarTrae();
    modal.hidden = false;
    $('mc-precio').focus();
  }

  if (modal) {
    $('mc-trae').addEventListener('input', () => {
      const trae = parseFloat($('mc-trae').value) || 1;
      if (trae > 1 && !$('mc-presentacion').value) $('mc-presentacion').value = 'Caja x ' + trae;
      pintarTrae();
    });
    $('mc-presentacion').addEventListener('input', pintarTrae);
    $('mc-cancelar').addEventListener('click', () => { modal.hidden = true; });
    $('mc-guardar').addEventListener('click', async () => {
      const datos = new FormData();
      datos.append('_csrf', form.querySelector('input[name="_csrf"]').value);
      [['nombre', 'mc-nombre'], ['concentracion', 'mc-concentracion'], ['forma_id', 'mc-forma'],
       ['laboratorio_id', 'mc-lab'], ['trae', 'mc-trae'], ['presentacion', 'mc-presentacion'],
       ['precio_venta', 'mc-precio'], ['iva', 'mc-iva'], ['codigo_barras', 'mc-barras'],
       ['registro', 'mc-registro']].forEach(([campo, id]) => datos.append(campo, $(id).value));
      if ($('mc-suelto').checked) datos.append('vende_suelto', '1');
      if ($('mc-vence').checked) datos.append('maneja_vencimiento', '1');
      datos.append('costo', costo);
      $('mc-guardar').disabled = true;
      try {
        const r = await fetch(modal.dataset.url, { method: 'POST', body: datos });
        const j = await r.json();
        if (!j.ok) {
          texto($('mc-error'), j.error || 'No se pudo crear el producto.');
          $('mc-error').hidden = false;
          return;
        }
        escoger(filaCrear, j.producto, j.presentacion_id);
        modal.hidden = true;
      } catch (e) {
        texto($('mc-error'), 'No se pudo hablar con el programa: ' + e);
        $('mc-error').hidden = false;
      } finally {
        $('mc-guardar').disabled = false;
      }
    });
  }
})();
