// =====================================================================
// PRECIOS DE LA COMPETENCIA en la ficha del producto (versión 1.1.27)
// ---------------------------------------------------------------------
// Pestaña «💲 Competencia». Todo va por fetch (sin recargar la página), para no
// perder lo que se esté editando en el resto de la ficha. El programa del servidor
// está en app/competencia.py:
//   GET  /productos/<id>/competencia          → lo anotado + comparación
//   POST /productos/<id>/competencia          → anotar un precio
//   POST /productos/competencia/<id>/borrar   → borrar uno
// =====================================================================
(function () {
  const panel = document.getElementById('panel-competencia');
  if (!panel) return;
  const url = panel.dataset.url;
  const puede = panel.dataset.puede === '1';
  const $ = (id) => document.getElementById(id);
  const tbody = $('comp-tabla').querySelector('tbody');
  const aviso = $('comp-aviso');
  let cargado = false;

  function pesos(n) {
    return '$' + Math.round(n || 0).toLocaleString('es-CO');
  }
  function fechaTexto(f) {
    return f ? f.slice(8, 10) + '/' + f.slice(5, 7) + '/' + f.slice(0, 4) : '—';
  }
  function csrf() {
    const c = document.querySelector('input[name="_csrf"]');
    return c ? c.value : '';
  }
  function avisar(texto, malo) {
    aviso.textContent = texto || '';
    aviso.className = malo ? 'texto-malo' : 'suave';
  }

  // Pinta todo lo que manda el servidor
  function pintar(d) {
    $('comp-pres').textContent = d.presentacion + ' (' + pesos(d.precio) + ')';
    // Resumen: su precio, su costo, su ganancia y el último precio de la competencia
    let res = 'Usted lo vende a <b>' + pesos(d.precio) + '</b> (' + d.presentacion + ')';
    if (d.costo) {
      res += ' · le cuesta ' + pesos(d.costo) + ' · gana <b class="' + (d.ganancia < 0 ? 'texto-malo' : '') + '">' +
        (d.ganancia === null ? '—' : Math.round(d.ganancia) + ' %') + '</b>';
    }
    if (d.ultimo) {
      const u = d.ultimo;
      res += '<br>Último de la competencia: <b>' + u.lugar + ' ' + pesos(u.equivalente) + '</b> (' +
        fechaTexto(u.fecha) + ') → ' + textoDiferencia(u);
    }
    $('comp-resumen').innerHTML = res;
    // Lugares ya usados (para escoger de la lista y no escribirlos cada vez)
    if (d.lugares) {
      $('comp-lugares').innerHTML = '';
      d.lugares.forEach(function (l) {
        const o = document.createElement('option');
        o.value = l;
        $('comp-lugares').appendChild(o);
      });
    }
    // Botones de búsqueda (abren Google en otra pestaña)
    const caja = $('comp-buscar');
    caja.querySelectorAll('a').forEach(function (a) { a.remove(); });
    (d.buscar || []).forEach(function (b) {
      const a = document.createElement('a');
      a.className = 'boton-chico secundario';
      a.href = b.url; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = b.nombre;
      caja.appendChild(a);
    });
    // La tabla de precios anotados
    tbody.innerHTML = '';
    if (!d.precios.length) {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td colspan="6" class="suave">Todavía no hay precios anotados.</td>';
      tbody.appendChild(tr);
    }
    d.precios.forEach(function (p) {
      const tr = document.createElement('tr');
      const viejo = p.dias !== null && p.dias > 90 ? ' · 🕰️ hace ' + p.dias + ' días' : '';
      const otraPres = p.factor !== d.factor ? '<br><small>anotado por ' + p.presentacion + ' a ' + pesos(p.precio) + '</small>' : '';
      tr.innerHTML =
        '<td>' + escapar(p.lugar) + (p.nota ? '<br><small>' + escapar(p.nota) + '</small>' : '') + '</td>' +
        '<td>' + fechaTexto(p.fecha) + '<br><small>' + escapar(p.usuario) + viejo + '</small></td>' +
        '<td class="num">' + pesos(p.equivalente) + otraPres + '</td>' +
        '<td class="num">' + textoDiferencia(p) + '</td>' +
        '<td class="num">' + (p.ganancia_a_su_precio === null ? '—' :
          '<span class="' + (p.ganancia_a_su_precio < 0 ? 'texto-malo' : '') + '">' + Math.round(p.ganancia_a_su_precio) + ' %</span>') + '</td>' +
        '<td>' + (puede ? '<button type="button" class="boton-chico secundario" data-borrar="' + p.id + '" title="Borrar">🗑️</button>' : '') + '</td>';
      tbody.appendChild(tr);
    });
  }
  function textoDiferencia(p) {
    if (p.diferencia === null) return '—';
    if (p.estado === 'caro') return '<span class="texto-malo">🔺 usted ' + Math.round(p.diferencia) + ' % más caro</span>';
    if (p.estado === 'barato') return '<span class="texto-bueno">🔻 usted ' + Math.round(-p.diferencia) + ' % más barato</span>';
    return '≈ parecido';
  }
  function escapar(t) {
    const d = document.createElement('div');
    d.textContent = t || '';
    return d.innerHTML;
  }

  async function cargar() {
    try {
      const r = await fetch(url, { credentials: 'same-origin' });
      const j = await r.json();
      if (j.ok) { pintar(j); cargado = true; } else avisar(j.error, true);
    } catch (e) {
      avisar('No se pudieron cargar los precios de la competencia.', true);
    }
  }

  async function anotar() {
    if (!puede) { avisar('Solo el administrador o el director técnico pueden anotar precios.', true); return; }
    const envio = new FormData();
    envio.append('_csrf', csrf());
    envio.append('precio', $('comp-precio').value);
    envio.append('lugar', $('comp-lugar').value);
    envio.append('fecha', $('comp-fecha').value);
    $('comp-anotar').disabled = true;
    try {
      const r = await fetch(url, { method: 'POST', body: envio, credentials: 'same-origin' });
      const j = await r.json();
      if (!j.ok) { avisar(j.error, true); return; }
      pintar(j);
      $('comp-precio').value = '';
      avisar('✔ Anotado.');
      $('comp-precio').focus();
    } catch (e) {
      avisar('No se pudo anotar: error de conexión.', true);
    } finally {
      $('comp-anotar').disabled = false;
    }
  }

  $('comp-anotar').addEventListener('click', anotar);
  // Enter en cualquier campo de esta pestaña = «Anotar» (y NO guardar todo el producto).
  // Se escucha en toda la pestaña porque el campo de fecha visible lo crea ui.js después.
  panel.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); anotar(); }
  });
  tbody.addEventListener('click', async function (e) {
    const b = e.target.closest('[data-borrar]');
    if (!b) return;
    if (window.confirmar && !(await window.confirmar('¿Borrar este precio de la competencia?'))) return;
    const envio = new FormData();
    envio.append('_csrf', csrf());
    try {
      const r = await fetch(panel.dataset.urlBorrar.replace(/0\/borrar$/, b.dataset.borrar + '/borrar'),
                            { method: 'POST', body: envio, credentials: 'same-origin' });
      const j = await r.json();
      if (j.ok) { pintar(j); avisar('Borrado.'); } else avisar(j.error, true);
    } catch (err) {
      avisar('No se pudo borrar: error de conexión.', true);
    }
  });

  // Fecha de hoy por defecto
  const hoy = new Date();
  $('comp-fecha').value = hoy.getFullYear() + '-' + String(hoy.getMonth() + 1).padStart(2, '0') + '-' +
                          String(hoy.getDate()).padStart(2, '0');
  $('comp-fecha').max = $('comp-fecha').value;

  // Se carga al abrir la pestaña (o de una vez si se llega con #competencia, desde el reporte)
  const tab = document.querySelector('.form-tabs .tab[data-tab="competencia"]');
  if (tab) tab.addEventListener('click', function () { if (!cargado) cargar(); });
  if (location.hash === '#competencia' && tab) tab.click();
})();
