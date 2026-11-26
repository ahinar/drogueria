"""CORREGIR UNA LÍNEA DE UNA RECEPCIÓN YA GUARDADA (versión 1.1.21).

EL CASO (le pasó a Fernando con el bisoprolol)
----------------------------------------------
Llegaron 2 CAJAS X 30, pero en «Viene en» quedó TABLETA: el programa guardó
2 tabletas, cada una con el costo de una caja entera. El POS no dejaba vender una
caja (pedía 30 y había 2) y la recepción no se podía editar.

QUÉ HACE
--------
En «Ver recepción», cada línea tiene «✎ Corregir». Ahí se escoge:
  - En qué llegó de verdad (Tableta, Caja x 30, u «otra»: cuántas trae).
  - Cuántas llegaron (en esa presentación).
  - El valor total de la línea: normalmente NO cambia (lo que se pagó es lo mismo,
    solo estaba mal la unidad), así que el costo de cada tableta se recalcula solo:
       $36.000 ÷ 60 tabletas = $600 la tableta (antes «$18.000 la tableta»).
  - Si la recepción ya se aprobó, cuántas quedan disponibles en el lote.
  - El motivo (obligatorio: es un registro de calidad).

Y el programa arregla TODO lo que depende de esa línea:
  1. La línea de la recepción (cantidad, presentación, costos por unidad).
  2. El LOTE (si ya existe): cantidad inicial, disponible y costo. Como las ventas
     calculan su costo con el del lote (utilidades.py, informes.py), las ventas
     que ya se hicieron de ese lote quedan con el costo bueno, sin tocarlas.
  3. El KARDEX: un movimiento «ajuste» por la diferencia de unidades.
  4. Cuentas por pagar: si cambió el valor total y la factura NO se ha pagado,
     el total a pagar cambia en la misma diferencia. Si ya se pagó, no se deja
     cambiar el valor (habría que anular el pago primero).
  5. Queda escrito en las observaciones de la línea y en la bitácora (quién,
     cuándo, antes y después, motivo).

Las rutas quedan en el mismo blueprint de recepciones (bp): /recepciones/<id>/linea/<id>/corregir
"""
from flask import flash, g, redirect, render_template, request, url_for

from . import recepciones as rec_mod
from .audit import registrar
from .auth import login_required, roles_required
from .db import ahora, get_db
from .formato import pesos

bp = rec_mod.bp


def _numero(texto):
    """'36.000' o '36000,50' → número. Vacío o malo → None."""
    texto = (texto or "").strip().replace("$", "").replace(" ", "")
    if not texto:
        return None
    if "," in texto:                                   # 9.800,50 → 9800.50
        texto = texto.replace(".", "").replace(",", ".")
    elif texto.count(".") >= 1 and all(len(x) == 3 for x in texto.split(".")[1:]):
        texto = texto.replace(".", "")                 # 36.000 → 36000
    try:
        return float(texto)
    except ValueError:
        return None


def _datos(rec_id, linea_id):
    """La recepción, la línea, su lote (o None) y las presentaciones posibles.
    Devuelve (datos, error): si error no está vacío, no se puede corregir."""
    db = get_db()
    rec = rec_mod._obtener(rec_id)
    linea = next((l for l in rec_mod._lineas_de(rec_id) if l["id"] == linea_id), None)
    if linea is None:
        return None, "Esa línea no es de esta recepción."
    if rec["estado"] not in ("borrador", "cuarentena", "aprobada"):
        return None, "Esta recepción fue rechazada: sus líneas no se corrigen."
    if linea["resultado"] == "rechazado":
        return None, "Esta línea fue rechazada (no entró al inventario): no hay nada que corregir."
    lote = db.execute("SELECT * FROM lotes WHERE recepcion_linea_id = ?", (linea_id,)).fetchone()
    # Ajustes a mano que ya tuvo el lote (ej. alguien ya lo corrigió de 2 a 60 en Inventario)
    ajustes = 0.0
    if lote:
        ajustes = db.execute("SELECT COALESCE(SUM(cantidad), 0) FROM movimientos_inventario "
                             "WHERE lote_id = ? AND tipo = 'ajuste'", (lote["id"],)).fetchone()[0]
    factor = float(linea["factor"] or 1)
    costo_con = linea["costo_con_iva"] if linea["costo_con_iva"] is not None else linea["costo_unitario"]
    return {
        "rec": rec, "linea": linea, "lote": lote, "ajustes": ajustes,
        "opciones": rec_mod._presentaciones_simples(linea["producto_id"]),
        "factor": factor,
        "cantidad": linea["cantidad_recibida"] / factor,          # en la presentación en que quedó
        "total": round(linea["cantidad_recibida"] * (costo_con or 0), 2),   # valor de la línea con IVA
    }, ""


@bp.route("/<int:rec_id>/linea/<int:linea_id>/corregir", methods=["GET", "POST"])
@login_required
@roles_required("administrador", "director_tecnico")
def corregir_linea(rec_id, linea_id):
    d, error = _datos(rec_id, linea_id)
    if error:
        flash(error, "error")
        return redirect(url_for("recepciones.ver", rec_id=rec_id))
    if request.method == "GET":
        return render_template("recepciones/corregir_linea.html", **d)

    f = request.form
    linea, lote, rec = d["linea"], d["lote"], d["rec"]
    errores = []

    # 1) ¿En qué llegó? (el «cuántas trae» de esa presentación)
    viene = (f.get("viene_en") or "").strip()
    if viene == "otra":
        factor = _numero(f.get("factor_otro"))
        if not factor or factor < 1:
            errores.append("Escriba cuántas unidades trae esa caja (1 o más).")
        nombre_pres = f"Caja x {factor:g}" if factor else None
    else:
        opcion = next((o for o in d["opciones"] if str(o["id"]) == viene), None)
        if opcion is None:
            errores.append("Escoja en qué llegó.")
            factor, nombre_pres = None, None
        else:
            factor, nombre_pres = float(opcion["factor"] or 1), opcion["nombre"]

    # 2) ¿Cuántas llegaron? y 3) ¿Cuánto vale la línea?
    cantidad = _numero(f.get("cantidad"))
    if not cantidad or cantidad <= 0:
        errores.append("Escriba cuántas llegaron (más de 0).")
    total = _numero(f.get("total"))
    if total is None or total < 0:
        errores.append("Escriba el valor total de la línea.")
    motivo = (f.get("motivo") or "").strip()
    if not motivo:
        errores.append("Escriba el motivo de la corrección (queda en el registro de calidad).")
    if errores:
        for e in errores:
            flash(e, "error")
        return render_template("recepciones/corregir_linea.html", **d, form=f)

    base = round(cantidad * factor, 4)                 # en unidades de inventario: 2 cajas x 30 = 60
    cambio_total = round(total - d["total"], 2)

    # 4) ¿Se puede cambiar el valor? Solo si la factura no se ha pagado
    if abs(cambio_total) >= 1 and rec["pago_estado"] == "pagada":
        flash("Esta factura ya está pagada: el valor total de la línea no se puede cambiar aquí "
              "(anule el pago en Cuentas por pagar, corrija y vuelva a pagar). "
              f"Deje el valor en {pesos(d['total'])} para corregir solo la cantidad.", "error")
        return render_template("recepciones/corregir_linea.html", **d, form=f)

    # 5) Los costos nuevos POR UNIDAD DE INVENTARIO (una tableta)
    #    costo con IVA = valor de la línea ÷ unidades; sin IVA = ÷ (1 + IVA).
    #    El «costo para la utilidad» (costo_unitario) sigue la misma regla que tenía la
    #    línea (con o sin IVA según si la droguería declara IVA): se conserva la proporción.
    tasa = (linea["iva_tarifa"] or 0) / 100
    costo_con = total / base
    costo_sin = costo_con / (1 + tasa)
    viejo_con = linea["costo_con_iva"] if linea["costo_con_iva"] is not None else linea["costo_unitario"]
    proporcion = (linea["costo_unitario"] / viejo_con) if viejo_con else 1
    costo_util = costo_con * proporcion

    # 6) El lote: cuántas quedan disponibles
    db = get_db()
    disponible = None
    if lote is not None:
        disponible = _numero(f.get("disponible"))
        if disponible is None or disponible < 0:
            flash("Escriba cuántas quedan disponibles en el lote (0 o más).", "error")
            return render_template("recepciones/corregir_linea.html", **d, form=f)

    # ---- Guardar todo junto ----
    antes = (f"{d['cantidad']:g} {linea['presentacion'] or linea['unidad_nombre'] or 'unidades'} "
             f"(= {linea['cantidad_recibida']:g}) · {pesos(d['total'])}")
    despues = (f"{cantidad:g} {nombre_pres if factor != 1 else (linea['unidad_nombre'] or 'unidades')} "
               f"(= {base:g}) · {pesos(total)}")
    nota = f"[Corregida {ahora()[:16]} por {g.user['nombre']}: {antes} → {despues}. Motivo: {motivo}]"
    facturada = (linea["cantidad_facturada"] or 0) / (linea["cantidad_recibida"] or 1) * base
    db.execute(
        "UPDATE recepcion_lineas SET cantidad_recibida = ?, cantidad_facturada = ?, factor = ?, "
        "presentacion = ?, costo_unitario = ?, costo_sin_iva = ?, costo_con_iva = ?, "
        "observaciones = TRIM(COALESCE(observaciones, '') || ' ' || ?) WHERE id = ?",
        (base, round(facturada, 4), factor, nombre_pres if factor != 1 else None,
         costo_util, costo_sin, costo_con, nota, linea["id"]))

    if lote is not None:
        diferencia = round(disponible - lote["cantidad_disponible"], 4)
        estado = lote["estado"]
        if estado == "agotado" and disponible > 0:
            estado = "disponible"
        elif estado == "disponible" and disponible == 0:
            estado = "agotado"
        db.execute("UPDATE lotes SET cantidad_inicial = ?, cantidad_disponible = ?, costo_unitario = ?, "
                   "estado = ?, actualizado_en = ? WHERE id = ?",
                   (base, disponible, costo_util, estado, ahora(), lote["id"]))
        # El kardex solo lleva lo que se puede vender (igual que al aprobar)
        if abs(diferencia) >= 0.001 and lote["estado"] in ("disponible", "agotado"):
            db.execute(
                "INSERT INTO movimientos_inventario (fecha, lote_id, producto_id, tipo, cantidad, "
                "referencia, referencia_id, usuario_id, usuario_nombre, observaciones, creado_en) "
                "VALUES (?,?,?, 'ajuste', ?, ?, ?, ?, ?, ?, ?)",
                (ahora(), lote["id"], linea["producto_id"], diferencia,
                 f"Corrección recepción {rec['numero']}", rec["id"], g.user["id"], g.user["nombre"],
                 motivo, ahora()))

    # Cuentas por pagar: si cambió el valor y la factura sigue pendiente
    if abs(cambio_total) >= 1 and rec["pago_estado"] == "pendiente":
        db.execute("UPDATE recepciones SET total_pagar = ROUND(total_pagar + ?, 2), actualizado_en = ? "
                   "WHERE id = ?", (cambio_total, ahora(), rec["id"]))
    db.commit()

    registrar("recepcion_linea_corregida", "recepciones", rec["id"],
              f"numero={rec['numero']} producto={linea['producto_nombre']} antes={antes} "
              f"despues={despues} disponible={disponible} motivo={motivo}")
    flash(f"Línea corregida: {linea['producto_nombre']} quedó en {despues}."
          + (f" El lote quedó con {disponible:g} disponibles." if lote is not None else ""), "ok")
    return redirect(url_for("recepciones.ver", rec_id=rec["id"]))
