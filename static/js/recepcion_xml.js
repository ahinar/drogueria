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
 */
(function () {
  'use strict';
  const form = document.getElementById('form-importar');
  if (!form) return;
  const URL_BUSCAR = form.dataset.urlBuscar;

  // Escribe texto en un elemento sin riesgo (nada de HTML de afuera)
  function texto(el, t) { el.textContent = t; return el; }

  function pintarPresentaciones(fila, presentaciones) {
    const sel = fila.querySelector('.imp-pres');
    sel.innerHTML = '';
    (presentaciones || [{ id: 0, nombre: '—', factor: 1 }]).forEach((o) => {
      const op = document.createElement('option');
      op.value = o.id;
      texto(op, o.nombre + (o.factor !== 1 ? ' (×' + o.factor + ')' : ''));
      sel.appendChild(op);
    });
  }

  function escoger(fila, p) {
    fila.querySelector('.imp-producto').value = p.id;
    texto(fila.querySelector('.imp-nombre'), p.codigo + ' · ' + p.nombre + ' ' + (p.concentracion || ''));
    fila.querySelector('.imp-escogido').hidden = false;
    fila.querySelector('.imp-buscar').hidden = true;
    fila.querySelector('.imp-resultados').innerHTML = '';
    pintarPresentaciones(fila, p.presentaciones);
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
  });
})();
