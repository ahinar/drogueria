// =====================================================================
// FOTOS EN LOTE (versión 1.1.27) — página Productos → «📷 Fotos en lote»
// ---------------------------------------------------------------------
// Va por la tabla, producto por producto, DESPACIO (una consulta cada 1,5 s):
// las bases de fotos son gratuitas y piden no hacer muchas consultas seguidas.
// Para cada producto usa la misma búsqueda del botón «🔎 Buscar foto» de la ficha
// (productos.api_foto_codigo), que además dice si el nombre se parece:
//     X-Parecido: «si» (✅ coincide) · «dudoso» / «no» (⚠️ mire bien)
// NINGUNA foto se guarda sola: aparece la miniatura y la persona le da «Usar».
// «Usar» manda la foto a productos.guardar_foto (app/productos_fotos.py).
// =====================================================================
(function () {
  const tabla = document.getElementById('tabla-fotos-lote');
  if (!tabla) return;
  const btnEmpezar = document.getElementById('lote-empezar');
  const btnParar = document.getElementById('lote-parar');
  const btnTodas = document.getElementById('lote-usar-todas');
  const estado = document.getElementById('lote-estado');
  const filas = Array.from(tabla.querySelectorAll('tbody tr'));
  const PAUSA = 1500;                 // milisegundos entre una consulta y la siguiente
  let parar = false;
  let corriendo = false;
  const fotos = new Map();            // fila → { blob, fuente, veredicto }

  const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
  function csrf() {
    const c = document.querySelector('input[name="_csrf"]');
    return c ? c.value : '';
  }
  function resultado(fila, texto, clase) {
    const td = fila.querySelector('.lote-resultado');
    td.textContent = texto;
    td.className = 'lote-resultado ' + (clase || 'suave');
  }
  function contar() {
    let si = 0, dudosas = 0, sin = 0, puestas = 0;
    filas.forEach(function (f) {
      const e = f.dataset.estado;
      if (e === 'si') si++;
      else if (e === 'dudoso') dudosas++;
      else if (e === 'sin') sin++;
      else if (e === 'puesta') puestas++;
    });
    return { si: si, dudosas: dudosas, sin: sin, puestas: puestas };
  }
  function pintarEstado(prefijo) {
    const c = contar();
    estado.textContent = (prefijo ? prefijo + ' ' : '') + '✅ ' + c.si + ' coinciden · ⚠️ ' + c.dudosas +
      ' dudosas · ✖ ' + c.sin + ' sin foto · 💾 ' + c.puestas + ' guardadas';
    btnTodas.hidden = c.si === 0;
  }

  // Guarda la foto de una fila en el producto
  async function usar(fila) {
    const dato = fotos.get(fila);
    if (!dato) return false;
    const envio = new FormData();
    envio.append('_csrf', csrf());
    const ext = (dato.blob.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg');
    envio.append('imagen', new File([dato.blob], 'foto_' + fila.dataset.codigo + '.' + ext, { type: dato.blob.type }));
    envio.append('fuente', dato.fuente);
    const acciones = fila.querySelector('.lote-acciones');
    acciones.textContent = 'Guardando…';
    try {
      const r = await fetch(fila.dataset.urlGuardar, { method: 'POST', body: envio, credentials: 'same-origin' });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || 'No se pudo guardar');
      fila.dataset.estado = 'puesta';
      fotos.delete(fila);
      resultado(fila, '💾 Foto guardada', 'foto-aviso-si');
      acciones.textContent = '';
      pintarEstado();
      return true;
    } catch (e) {
      acciones.textContent = '';
      resultado(fila, 'No se pudo guardar: ' + e.message, 'foto-aviso-dudoso');
      ponerBotones(fila);
      return false;
    }
  }
  function ponerBotones(fila) {
    const acciones = fila.querySelector('.lote-acciones');
    acciones.innerHTML = '';
    const si = document.createElement('button');
    si.type = 'button'; si.className = 'boton-chico'; si.textContent = '✔ Usar';
    si.addEventListener('click', function () { usar(fila); });
    const no = document.createElement('button');
    no.type = 'button'; no.className = 'boton-chico secundario'; no.textContent = '✖ No';
    no.addEventListener('click', function () {
      fotos.delete(fila);
      fila.dataset.estado = 'descartada';
      fila.querySelector('.lote-foto').innerHTML = '';
      acciones.innerHTML = '';
      resultado(fila, 'No se usó', 'suave');
      pintarEstado();
    });
    acciones.append(si, ' ', no);
  }

  // Busca la foto de UNA fila
  async function buscar(fila) {
    resultado(fila, 'Buscando…', 'suave');
    try {
      const url = tabla.dataset.urlBuscar + '?codigo=' + encodeURIComponent(fila.dataset.codigo) +
                  '&nombre=' + encodeURIComponent(fila.dataset.nombre);
      const r = await fetch(url, { credentials: 'same-origin' });
      if (!r.ok) {
        const j = await r.json().catch(function () { return {}; });
        fila.dataset.estado = 'sin';
        // Solo la primera frase (el porqué completo está en la ficha, con «Buscar foto»)
        const error = (j.error || 'No se encontró').split('. ')[0];
        resultado(fila, '✖ ' + error, 'suave');
        fila.title = j.error || '';
        return error.indexOf('No se pudo conectar') === 0 ? 'sin-internet' : null;
      }
      const blob = await r.blob();
      const fuente = decodeURIComponent(r.headers.get('X-Fuente') || '');
      const nombre = decodeURIComponent(r.headers.get('X-Nombre') || '');
      const veredicto = r.headers.get('X-Parecido') === 'si' ? 'si' : 'dudoso';
      fotos.set(fila, { blob: blob, fuente: fuente, veredicto: veredicto });
      fila.dataset.estado = veredicto;
      const img = document.createElement('img');
      img.src = URL.createObjectURL(blob);
      img.alt = 'Foto encontrada';
      img.className = 'lote-miniatura';
      const celda = fila.querySelector('.lote-foto');
      celda.innerHTML = '';
      celda.appendChild(img);
      resultado(fila, (veredicto === 'si' ? '✅ Coincide: ' : '⚠️ La base dice: ') + '«' + (nombre || 'sin nombre') +
                '» (' + fuente + ')', veredicto === 'si' ? 'foto-aviso-si' : 'foto-aviso-dudoso');
      ponerBotones(fila);
    } catch (e) {
      fila.dataset.estado = 'sin';
      resultado(fila, '✖ Error de conexión', 'suave');
    }
  }

  btnEmpezar.addEventListener('click', async function () {
    if (corriendo) return;
    corriendo = true; parar = false;
    btnEmpezar.disabled = true; btnParar.hidden = false;
    const pendientes = filas.filter(function (f) { return !f.dataset.estado || f.dataset.estado === 'sin'; });
    for (let i = 0; i < pendientes.length; i++) {
      if (parar) break;
      pintarEstado('Buscando ' + (i + 1) + ' de ' + pendientes.length + '…');
      const r = await buscar(pendientes[i]);
      // Si no hay internet, no tiene sentido seguir con los demás: se para y se avisa
      if (r === 'sin-internet') {
        pendientes[i].dataset.estado = '';           // se puede volver a intentar después
        parar = true;
        estado.textContent = '✖ No hay conexión con las páginas de fotos. Revise el internet y dele «Seguir buscando».';
        break;
      }
      if (i < pendientes.length - 1) await esperar(PAUSA);
    }
    corriendo = false;
    btnParar.hidden = true;
    btnEmpezar.disabled = false;
    btnEmpezar.textContent = parar ? '▶ Seguir buscando' : '▶ Buscar otra vez las que faltan';
    if (!estado.textContent.startsWith('✖')) pintarEstado(parar ? 'En pausa.' : 'Terminado.');
  });
  btnParar.addEventListener('click', function () { parar = true; });
  btnTodas.addEventListener('click', async function () {
    const lista = filas.filter(function (f) { return f.dataset.estado === 'si' && fotos.has(f); });
    btnTodas.disabled = true;
    for (const f of lista) await usar(f);
    btnTodas.disabled = false;
    pintarEstado();
  });
})();
