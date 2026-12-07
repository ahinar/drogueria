"""CARGAR LA FACTURA ELECTRÓNICA EN LA RECEPCIÓN (versión 1.1.24, pedido de Fernando).

EL FLUJO (3 pasos)
------------------
  1. /recepciones/importar           → se escoge el XML (o el .zip) que llegó al correo.
  2. Pantalla «Revisar factura»      → el programa la lee (app/factura_xml.py) y empareja
                                       cada producto de la factura con uno de la droguería:
        a. ¿Ya lo emparejaron antes con este proveedor?  (tabla proveedor_productos)
        b. ¿Su código de barras es el de un producto o de una caja/sobre?
        c. Si no, sale en ROJO para escogerlo a mano (buscador) u omitirlo.
     Arriba: el proveedor (encontrado por el NIT, o «crear») y si la factura ya se cargó.
  3. «Pasar a la recepción»          → se arma una recepción ABIERTA (la misma de
     «Guardar y seguir después», ver recepciones._guardar_borrador) con todas las líneas:
     producto, en qué llegó, cantidad, costo, IVA, y lote/vencimiento si la factura los
     trae. Se abre en la pantalla de siempre para REVISAR con la caja en la mano, llenar
     lo que falte y «Confirmar recepción». Lo emparejado queda RECORDADO.

Nada se guarda en el inventario hasta confirmar: la recepción técnica (revisar
estado, lote, vencimiento y registro) sigue siendo obligatoria.
"""
import json

from flask import flash, g, redirect, render_template, request, url_for

from . import factura_ficha, factura_xml
from . import presentaciones as pres
from .audit import registrar
from .auth import login_required
from .db import ahora, get_db
from .recepciones import (_guardar_borrador, _presentaciones_simples, _proveedores, _siguiente_numero,
                          _token_nuevo, bp)

IVAS = (0, 5, 19)          # las tarifas que tiene la recepción


def _clave(linea):
    """Cómo se recuerda un producto del proveedor: su código, o «barras:770...»."""
    if linea.get("codigo_proveedor"):
        return linea["codigo_proveedor"]
    return f"barras:{linea['codigo_barras']}" if linea.get("codigo_barras") else ""


def _proveedor_por_nit(db, nit):
    """El proveedor de la droguería con ese NIT (se comparan solo los dígitos; el dígito de
    verificación puede estar o no: «901515179-1» y «901515179» son el mismo)."""
    if not nit:
        return None
    for p in db.execute("SELECT id, nit, razon_social FROM proveedores WHERE activo = 1"):
        d = factura_xml.solo_digitos(p["nit"])
        if d == nit or (d.startswith(nit) and len(d) == len(nit) + 1):
            return p
    return None


def _producto(db, producto_id):
    return db.execute("SELECT id, codigo, nombre, concentracion, registro_sanitario, maneja_vencimiento "
                      "FROM productos WHERE id = ? AND activo = 1", (producto_id,)).fetchone()


def emparejar(db, factura, proveedor_id):
    """A cada línea le agrega: producto (o None), presentacion_id, presentaciones y «como»:
    'recordado' (ya se había emparejado), 'barras' (por el código de barras) o '' (falta)."""
    for ln in factura["lineas"]:
        ln.update({"producto": None, "presentacion_id": pres.PRINCIPAL, "presentaciones": [], "como": "",
                   # 1.1.26: cuántas trae lo que se compra, según la descripción («X12U» → 12)
                   "trae": factura_ficha.trae_de(ln["descripcion"]), "factor_otro": ""})
        # a. ¿Recordado de antes?
        clave = _clave(ln)
        if proveedor_id and clave:
            r = db.execute("SELECT producto_id, presentacion_id, factor_otro FROM proveedor_productos "
                           "WHERE proveedor_id = ? AND codigo = ?", (proveedor_id, clave)).fetchone()
            if r and _producto(db, r["producto_id"]):
                ln.update(producto=dict(_producto(db, r["producto_id"])), presentacion_id=r["presentacion_id"],
                          como="recordado")
                if r["factor_otro"]:                       # 1.1.26: «Otra caja x N» recordada
                    ln.update(presentacion_id="otra", factor_otro=r["factor_otro"])
        # b. Por el código de barras: primero el de una caja/sobre, después el de la unidad
        if ln["producto"] is None and ln["codigo_barras"]:
            caja = db.execute("SELECT pp.id, pp.producto_id FROM producto_presentaciones pp JOIN productos p "
                              "ON p.id = pp.producto_id WHERE pp.codigo_barras = ? AND p.activo = 1 LIMIT 1",
                              (ln["codigo_barras"],)).fetchone()
            unidad = db.execute("SELECT id FROM productos WHERE codigo_barras = ? AND activo = 1 LIMIT 1",
                                (ln["codigo_barras"],)).fetchone()
            if caja:
                ln.update(producto=dict(_producto(db, caja["producto_id"])), presentacion_id=caja["id"], como="barras")
            elif unidad:
                ln.update(producto=dict(_producto(db, unidad["id"])), como="barras")
        if ln["producto"]:
            ln["presentaciones"] = _presentaciones_simples(ln["producto"]["id"])
            # Si la presentación recordada ya no existe, se vuelve a la unidad principal
            if ln["presentacion_id"] != "otra" and not any(o["id"] == ln["presentacion_id"]
                                                           for o in ln["presentaciones"]):
                ln["presentacion_id"] = pres.PRINCIPAL
            # 1.1.26: si llegó por «Unidad» pero la descripción dice que trae varias (X12U),
            # se propone la caja de la ficha con ese tamaño, o «Otra caja x 12» si no la tiene.
            if ln["presentacion_id"] == pres.PRINCIPAL and ln["como"] != "recordado" and ln["trae"] > 1:
                igual = next((o for o in ln["presentaciones"] if o["factor"] == ln["trae"]), None)
                if igual:
                    ln["presentacion_id"] = igual["id"]
                else:
                    ln.update(presentacion_id="otra", factor_otro=ln["trae"])
            # ¿El registro sanitario de la factura es distinto al de la ficha? (solo para avisar)
            rs_ficha = (ln["producto"]["registro_sanitario"] or "").upper().replace(" ", "")
            rs_fact = (ln["registro"] or "").upper().replace(" ", "")
            ln["rs_distinto"] = bool(rs_ficha and rs_fact and rs_fact not in rs_ficha and rs_ficha not in rs_fact)
        else:
            # 1.1.25: los productos MÁS PARECIDOS (para tocar uno) y la ficha para crearlo si no existe
            ln["sugerencias"] = [dict(s, presentaciones=_presentaciones_simples(s["id"]))
                                 for s in factura_ficha.sugerir(db, ln["descripcion"])]
            ln["ficha"] = factura_ficha.adivinar(db, ln)
    return factura


def _ya_cargada(db, proveedor_id, numero):
    """¿Esta factura ya se recibió (o está abierta)? Devuelve el número de recepción o ''."""
    if not numero:
        return ""
    fila = db.execute("SELECT numero FROM recepciones WHERE factura_numero = ? AND (? IS NULL OR proveedor_id = ?) "
                      "LIMIT 1", (numero, proveedor_id, proveedor_id)).fetchone()
    if fila:
        return fila["numero"]
    fila = db.execute("SELECT id FROM recepciones_espera WHERE factura_numero = ? LIMIT 1", (numero,)).fetchone()
    return "una recepción abierta" if fila else ""


def _aprender_barras(db, producto_id, pres_id, barras):
    """Guarda el código de barras en la caja/sobre escogido (o en el producto, si llega por
    unidad) cuando no tiene ninguno y nadie más lo usa. Devuelve True si lo guardó. 1.1.25."""
    from . import codigos_barras as cb
    if cb.dueno(db, barras, producto_id):              # lo tiene OTRO producto: no se toca
        return False
    if pres_id and pres_id != pres.PRINCIPAL:
        fila = db.execute("SELECT codigo_barras FROM producto_presentaciones WHERE id = ? AND producto_id = ?",
                          (pres_id, producto_id)).fetchone()
        if fila is None or fila["codigo_barras"]:
            return False
        ya = db.execute("SELECT 1 FROM productos WHERE id = ? AND codigo_barras = ?", (producto_id, barras)).fetchone()
        if ya:
            return False
        db.execute("UPDATE producto_presentaciones SET codigo_barras = ? WHERE id = ?", (barras, pres_id))
        return True
    fila = db.execute("SELECT codigo_barras FROM productos WHERE id = ?", (producto_id,)).fetchone()
    if fila["codigo_barras"] or db.execute("SELECT 1 FROM producto_presentaciones WHERE producto_id = ? "
                                           "AND codigo_barras = ?", (producto_id, barras)).fetchone():
        return False
    db.execute("UPDATE productos SET codigo_barras = ? WHERE id = ?", (barras, producto_id))
    return True


@bp.route("/importar/crear-producto", methods=["POST"])
@login_required
def importar_crear_producto():
    """«➕ Crear este producto» (1.1.25): crea el producto con la ficha que se armó de la
    descripción de la factura (factura_ficha.adivinar) y que la persona revisó en la ventana.

    Cómo queda (igual que un producto creado en la recepción, ver api_crear_producto):
      - Se cuenta en «Unidad» (la cápsula, el tubo).
      - Si se compra en caja (trae > 1): la «Caja x 30» queda como presentación, con el
        CÓDIGO DE BARRAS de la factura (es el de la caja) y el precio de la caja.
      - Si trae 1: el código de barras queda en el producto.
    Devuelve el producto y en qué presentación llega, para ponerlo en la línea.
    """
    from flask import jsonify
    from . import codigos_barras as cb
    from .importador import _num, _unidad_id
    from .productos import _id_unidad_basica, _siguiente_codigo
    from .recepciones_productos import _producto_duplicado
    db = get_db()
    f = request.form
    nombre = " ".join((f.get("nombre") or "").split()).upper()
    if not nombre:
        return jsonify({"ok": False, "error": "El nombre es obligatorio."}), 400
    concentracion = (f.get("concentracion") or "").strip() or None
    lab = int(f["laboratorio_id"]) if (f.get("laboratorio_id") or "").isdigit() else None
    forma = int(f["forma_id"]) if (f.get("forma_id") or "").isdigit() else None
    trae = _num(f.get("trae") or "1", 1.0) or 1.0
    precio = _num(f.get("precio_venta") or "", 0.0)
    if precio <= 0:
        return jsonify({"ok": False, "error": "Escriba el precio de venta (no puede quedar en $0)."}), 400
    barras = (f.get("codigo_barras") or "").strip() or None
    ocupado = cb.dueno(db, barras)
    if ocupado:
        return jsonify({"ok": False, "error": cb.texto(ocupado) + " ¿Es ese mismo producto? Escójalo en vez de crearlo."}), 400
    dup = _producto_duplicado(nombre, lab, concentracion)
    if dup:
        return jsonify({"ok": False, "error": f"Ya existe: {dup['codigo']} — {dup['nombre']}. Escójalo en el buscador."}), 409
    iva = int(f.get("iva") or 0)
    basica = _id_unidad_basica()
    if basica is None:
        return jsonify({"ok": False, "error": "No existe la unidad «Unidad» en Unidades de medida."}), 400
    vende_suelto = 1 if (trae <= 1 or f.get("vende_suelto")) else 0
    costo = _num(f.get("costo") or "", 0.0)
    pid = db.execute(
        "INSERT INTO productos (codigo, nombre, concentracion, laboratorio_id, forma_farmaceutica_id, "
        "registro_sanitario, precio_venta, unidad_venta_id, maneja_vencimiento, activo, creado_en, "
        "iva_tipo, iva_tarifa) VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?)",
        (_siguiente_codigo(), nombre, concentracion, lab, forma, (f.get("registro") or "").strip() or None,
         round(precio / trae, 2), basica, 1 if f.get("maneja_vencimiento") else 0, ahora(),
         "gravado" if iva else "excluido", iva)).lastrowid
    db.execute("UPDATE productos SET vende_suelto = ?, precio_compra = ? WHERE id = ?",
               (vende_suelto, round(costo / trae, 4), pid))
    pres_id = pres.PRINCIPAL
    if trae > 1:
        uid = _unidad_id(db, (f.get("presentacion") or "").strip() or f"Caja x {trae:g}", {})
        pres_id = db.execute("INSERT INTO producto_presentaciones (producto_id, unidad_id, factor, precio_venta, "
                             "codigo_barras, creado_en) VALUES (?,?,?,?,?,?)",
                             (pid, uid, trae, precio, barras, ahora())).lastrowid
        db.execute("UPDATE productos SET venta_defecto_unidad_id = ? WHERE id = ?", (uid, pid))
    else:
        db.execute("UPDATE productos SET codigo_barras = ? WHERE id = ?", (barras, pid))
    db.commit()
    registrar("producto_creado_rapido", "productos", pid, f"nombre={nombre} (desde factura electrónica)")
    p = db.execute("SELECT id, codigo, nombre, concentracion FROM productos WHERE id = ?", (pid,)).fetchone()
    return jsonify({"ok": True, "producto": dict(p) | {"presentaciones": _presentaciones_simples(pid)},
                    "presentacion_id": pres_id})


@bp.route("/importar", methods=["GET", "POST"])
@login_required
def importar():
    """Paso 1 (escoger el archivo) y paso 2 (revisar lo que se leyó)."""
    if request.method == "GET":
        return render_template("recepciones/importar.html", factura=None)
    archivo = request.files.get("archivo")
    if not archivo or not archivo.filename:
        flash("Escoja el archivo XML (o el .zip) de la factura.", "error")
        return redirect(url_for("recepciones.importar"))
    try:
        factura = factura_xml.leer(archivo.read(), archivo.filename)
    except factura_xml.FacturaInvalida as e:
        flash(f"No se pudo leer la factura: {e}", "error")
        return redirect(url_for("recepciones.importar"))
    db = get_db()
    prov = _proveedor_por_nit(db, factura["proveedor_nit"])
    emparejar(db, factura, prov["id"] if prov else None)
    return render_template("recepciones/importar.html", factura=factura, proveedor=prov,
                           proveedores=_proveedores(),
                           ya_cargada=_ya_cargada(db, prov["id"] if prov else None, factura["numero"]),
                           factura_json=_json_factura(factura), **_listas())


def _json_factura(factura):
    """Lo que viaja escondido en la página para el paso 3 (sin lo que se calcula de nuevo)."""
    quitar = ("producto", "presentaciones", "sugerencias", "ficha")
    return json.dumps({k: v for k, v in factura.items() if k != "lineas"} |
                      {"lineas": [{k: v for k, v in ln.items() if k not in quitar} for ln in factura["lineas"]]})


def _listas():
    """Las listas de la ventana «Crear producto» (1.1.25)."""
    from .recepciones import _catalogo, _laboratorios
    return {"formas": _catalogo("forma_farmaceutica"), "laboratorios": _laboratorios()}


@bp.route("/importar/pasar", methods=["POST"])
@login_required
def importar_pasar():
    """Paso 3: arma la recepción ABIERTA con las líneas y recuerda lo emparejado."""
    from werkzeug.datastructures import MultiDict
    db = get_db()
    f = request.form
    try:
        factura = json.loads(f.get("factura_json") or "")
    except ValueError:
        flash("Se perdieron los datos de la factura: vuelva a cargar el archivo.", "error")
        return redirect(url_for("recepciones.importar"))

    # ---- El proveedor: uno que ya existe, o se crea con el nombre y NIT de la factura ----
    escogido = f.get("proveedor_id", "")
    if escogido == "nuevo":
        nit = factura.get("proveedor_nit") or ""
        existe = _proveedor_por_nit(db, nit)
        if existe:
            proveedor_id = existe["id"]
        else:
            proveedor_id = db.execute(
                "INSERT INTO proveedores (nit, razon_social, activo, creado_en) VALUES (?, ?, 1, ?)",
                (nit, factura.get("proveedor_nombre") or "Proveedor sin nombre", ahora())).lastrowid
            registrar("proveedor_creado", "proveedores", proveedor_id, f"desde factura electrónica nit={nit}")
    elif escogido.isdigit():
        proveedor_id = int(escogido)
    else:
        flash("Escoja el proveedor.", "error")
        return redirect(url_for("recepciones.importar"))

    # ---- Las líneas ----
    campos = MultiDict()
    faltan, sin_lote, omitidas, aprendidos = [], [], 0, 0
    for ln in factura["lineas"]:
        n = ln["n"]
        if f.get(f"omitir_{n}"):
            omitidas += 1
            continue
        pid = f.get(f"producto_{n}", "")
        producto = _producto(db, int(pid)) if pid.isdigit() else None
        if producto is None:
            faltan.append(f"{n}. {ln['descripcion']}")
            continue
        pres_txt = f.get(f"presentacion_{n}", "0")
        factor_otro = None
        if pres_txt == "otra":
            # 1.1.26: «Otra caja…» (la ficha no la tiene): cuántas trae
            try:
                factor_otro = float((f.get(f"factor_otro_{n}") or "").replace(",", "."))
            except ValueError:
                factor_otro = 0
            if factor_otro <= 1:
                faltan.append(f"{n}. {ln['descripcion']} (escriba cuántas trae la caja)")
                continue
            pres_id = pres.PRINCIPAL
        else:
            pres_id = int(pres_txt) if pres_txt.lstrip("-").isdigit() else pres.PRINCIPAL
        # 1.1.26: la cantidad se puede cambiar en la revisión (si llegó menos de lo facturado)
        try:
            cantidad = float((f.get(f"cantidad_{n}") or "").replace(",", ".") or ln["cantidad"])
        except ValueError:
            cantidad = ln["cantidad"]
        # Se RECUERDA para la próxima factura de este proveedor
        clave = _clave(ln)
        if clave:
            db.execute("INSERT INTO proveedor_productos (proveedor_id, codigo, descripcion, producto_id, "
                       "presentacion_id, factor_otro, usuario_nombre, creado_en) VALUES (?,?,?,?,?,?,?,?) "
                       "ON CONFLICT (proveedor_id, codigo) DO UPDATE SET producto_id = excluded.producto_id, "
                       "presentacion_id = excluded.presentacion_id, factor_otro = excluded.factor_otro, "
                       "descripcion = excluded.descripcion, "
                       "usuario_nombre = excluded.usuario_nombre, actualizado_en = excluded.creado_en",
                       (proveedor_id, clave, ln["descripcion"], producto["id"], pres_id, factor_otro,
                        g.user["nombre"], ahora()))
        # 1.1.25: APRENDER el código de barras de la factura, si el producto (o la caja escogida)
        # no lo tiene y ningún otro producto lo usa. Así se reconoce solo con CUALQUIER proveedor
        # (y sirve para escanear en el POS).
        if ln.get("codigo_barras") and not factor_otro and _aprender_barras(db, producto["id"], pres_id,
                                                                            ln["codigo_barras"]):
            aprendidos += 1
        if producto["maneja_vencimiento"] and not (ln["lote"] and ln["vence"]):
            sin_lote.append(producto["nombre"])
        iva = min(IVAS, key=lambda t: abs(t - (ln["iva"] or 0)))      # 19,00 → 19 (la más cercana)
        # «Otra caja x 12» → la unidad de medida «Caja x 12» (se crea si no existe). Así la
        # pantalla de la recepción la muestra en «UdM» (ella trabaja con unidades: "u<id>").
        if factor_otro:
            from .importador import _unidad_id
            pres_linea = f"u{_unidad_id(db, f'Caja x {factor_otro:g}', {})}"
        else:
            pres_linea = pres_id
        for campo, valor in (("linea_producto_id", producto["id"]), ("linea_lote", ln["lote"]),
                             ("linea_vencimiento", ln["vence"]), ("linea_cantidad_recibida", f"{cantidad:g}"),
                             ("linea_presentacion", pres_linea),
                             ("linea_factor_otro", ""),
                             ("linea_costo", f"{ln['costo']:g}" if ln["costo"] else ""), ("linea_iva", iva),
                             ("linea_temperatura_ingreso", ""), ("linea_empaque", "bueno"),
                             ("linea_resultado", "aceptado"), ("linea_motivo", "")):
            campos.add(campo, str(valor))
    if faltan:
        db.rollback()
        flash("Falta escoger el producto de la droguería (o marcar «Omitir») en: " + "; ".join(faltan[:6])
              + ("…" if len(faltan) > 6 else ""), "error")
        # Se vuelve a mostrar la revisión con lo mismo (no hay que volver a subir el archivo)
        factura_viva = emparejar(db, {**factura, "lineas": [dict(x) for x in factura["lineas"]]}, proveedor_id)
        for ln in factura_viva["lineas"]:          # lo que ya había escogido a mano
            pid = f.get(f"producto_{ln['n']}", "")
            if pid.isdigit() and _producto(db, int(pid)):
                ln.update(producto=dict(_producto(db, int(pid))), presentaciones=_presentaciones_simples(int(pid)),
                          como=ln["como"] or "manual")
            ln["omitir"] = bool(f.get(f"omitir_{ln['n']}"))
            if f.get(f"presentacion_{ln['n']}") == "otra":
                ln.update(presentacion_id="otra", factor_otro=f.get(f"factor_otro_{ln['n']}") or "")
            if f.get(f"cantidad_{ln['n']}"):
                ln["cantidad"] = float((f.get(f"cantidad_{ln['n']}") or "0").replace(",", ".") or 0)
        return render_template("recepciones/importar.html", factura=factura_viva,
                               proveedor=db.execute("SELECT id, nit, razon_social FROM proveedores WHERE id = ?",
                                                    (proveedor_id,)).fetchone(),
                               proveedores=_proveedores(), ya_cargada="", factura_json=f.get("factura_json"),
                               **_listas())

    # ---- Datos generales de la recepción ----
    notas = " ".join(factura.get("notas") or [])
    campos.update({
        "numero": _siguiente_numero(), "proveedor_id": str(proveedor_id),
        "factura_numero": factura.get("numero") or "", "remision_numero": "", "temperatura_llegada": "",
        "pago_modo": "credito", "pago_vence": factura.get("vence_pago") or "", "pago_origen": "",
        "observaciones": (f"Cargada de la factura electrónica {factura.get('numero')} del {factura.get('fecha')}. "
                          + (notas[:300] if notas else "")).strip(),
    })
    token = _token_nuevo()
    espera_id, n = _guardar_borrador(campos, None, token)
    db.commit()
    registrar("recepcion_importada_xml", "recepciones_espera", espera_id,
              f"factura={factura.get('numero')} proveedor={proveedor_id} lineas={n} omitidas={omitidas}")
    flash(f"Factura {factura.get('numero')} cargada: {n} línea(s). Revise cada una con la caja en la mano "
          "y luego «Confirmar recepción».", "ok")
    if aprendidos:
        flash(f"Se guardó el código de barras de la factura en {aprendidos} producto(s) que no lo tenían.", "ok")
    if sin_lote:
        flash(f"Les falta lote o vencimiento (la factura no lo traía): {', '.join(sin_lote[:8])}"
              + ("…" if len(sin_lote) > 8 else ""), "error")
    return redirect(url_for("recepciones.nueva", espera=espera_id))
