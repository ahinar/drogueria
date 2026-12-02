"""GASTOS EN EFECTIVO: ¿DE QUÉ CAJA SALIÓ LA PLATA? (versión 1.1.23)

EL PROBLEMA (lo encontró Fernando)
----------------------------------
En Dinero → Gastos → Nuevo gasto, con forma de pago «efectivo», el gasto quedaba
registrado (cuenta en los reportes y en la utilidad) pero NO bajaba de ninguna caja.
Fernando sacó la plata de la CAJA MENOR y el saldo de la caja menor no bajó.
(El botón «💸 Registrar gasto» del POS sí preguntaba de dónde salió; Gastos no.)

LA SOLUCIÓN
-----------
Ahora, cuando el gasto es en efectivo, el formulario pregunta «¿De dónde salió la plata?»:
  - caja_menor → un movimiento «Gasto pagado» en la caja menor (baja su saldo).
  - pos        → una salida de la caja del POS ABIERTA (cuenta en el cierre de caja).
  - ninguna    → no toca ninguna caja (ej. lo pagó de su bolsillo).

Y si después se EDITA o se ANULA el gasto, la caja se arregla sola:
  - Caja menor: el movimiento se actualiza (monto, motivo). Si el gasto se anula, el
    movimiento queda en la lista pero YA NO RESTA (ver caja_menor.saldo_actual): si se
    reactiva, vuelve a restar.
  - Caja del POS: solo se puede tocar mientras ESA caja siga abierta. Si ya se cerró,
    el cierre quedó hecho con esa plata: no se deja cambiar el monto ni de dónde salió,
    ni se cambia nada al anular (se avisa).

Dónde queda guardado:
  gastos.origen          'caja_menor' / 'pos' / 'ninguna' ('general' = gastos viejos)
  gastos.caja_id         la caja del POS (si origen = 'pos')
  caja_menor_movimientos.gasto_id   el movimiento de caja menor de ese gasto
  caja_movimientos.gasto_id         la salida de la caja del POS de ese gasto (columna nueva, migración 45)
"""
from flask import g

from .db import ahora

# Las opciones del formulario (en este orden)
ORIGENES = {
    "caja_menor": "Caja menor",
    "pos": "Caja del POS abierta (cuenta en el cierre)",
    "ninguna": "No afecta ninguna caja (ej. de mi bolsillo)",
}


def caja_pos_abierta(db):
    """La caja del POS abierta ahora, o None."""
    return db.execute("SELECT * FROM cajas WHERE estado = 'abierta' ORDER BY id DESC LIMIT 1").fetchone()


def texto_origen(gasto, numero_caja=None):
    """Para la lista de gastos: de dónde salió. Ej. «Caja menor», «Caja POS #12», «—»."""
    if gasto["forma_pago"] != "efectivo":
        return "—"
    if gasto["origen"] == "caja_menor":
        return "Caja menor"
    if gasto["origen"] == "pos":
        return f"Caja POS #{numero_caja}" if numero_caja else "Caja POS"
    return "—"


def caja_cerrada(db, gasto):
    """¿El gasto salió de una caja del POS que YA se cerró? (entonces no se puede cambiar su plata)."""
    if gasto is None or gasto["origen"] != "pos" or gasto["forma_pago"] != "efectivo" or not gasto["caja_id"]:
        return False
    caja = db.execute("SELECT estado FROM cajas WHERE id = ?", (gasto["caja_id"],)).fetchone()
    return caja is not None and caja["estado"] != "abierta"


def sincronizar(db, gasto_id):
    """Deja la plata de las cajas de acuerdo con lo que dice el gasto. No hace commit.

    Se llama después de crear, editar, anular o reactivar un gasto. Devuelve un aviso
    (texto) si algo no se pudo hacer, o "" si todo quedó bien.
    """
    gasto = db.execute("SELECT * FROM gastos WHERE id = ?", (gasto_id,)).fetchone()
    efectivo = gasto["forma_pago"] == "efectivo"
    motivo = gasto["descripcion"]
    usuario_id = g.user["id"] if g.get("user") else None
    usuario_nombre = g.user["nombre"] if g.get("user") else None

    # ---- 1) CAJA MENOR ----
    mov_cm = db.execute("SELECT * FROM caja_menor_movimientos WHERE gasto_id = ? AND tipo = 'gasto'",
                        (gasto_id,)).fetchone()
    debe_cm = efectivo and gasto["origen"] == "caja_menor"
    if debe_cm and mov_cm is None:
        db.execute("INSERT INTO caja_menor_movimientos (fecha, tipo, monto, motivo, gasto_id, usuario_id, "
                   "usuario_nombre, creado_en) VALUES (?, 'gasto', ?, ?, ?, ?, ?, ?)",
                   (ahora(), gasto["monto"], motivo, gasto_id, usuario_id, usuario_nombre, ahora()))
    elif debe_cm:
        # Ya existía: se actualiza (si se anuló, sigue ahí pero no resta: ver saldo_actual)
        db.execute("UPDATE caja_menor_movimientos SET monto = ?, motivo = ? WHERE id = ?",
                   (gasto["monto"], motivo, mov_cm["id"]))
    elif mov_cm is not None:
        # Ya no sale de la caja menor (cambió la forma de pago o el origen): se quita
        db.execute("DELETE FROM caja_menor_movimientos WHERE id = ?", (mov_cm["id"],))

    # ---- 2) CAJA DEL POS ----
    sql_mov = ("SELECT m.*, c.estado AS caja_estado, c.numero AS caja_numero FROM caja_movimientos m "
               "JOIN cajas c ON c.id = m.caja_id WHERE ")
    mov_pos = db.execute(sql_mov + "m.gasto_id = ?", (gasto_id,)).fetchone()
    if mov_pos is None and gasto["origen"] == "pos" and gasto["caja_id"]:
        # Gastos hechos en el POS ANTES de la 1.1.23: su salida de caja no decía de qué gasto
        # era. Se busca por la caja y el motivo y se amarra, para no crear otra salida (doble).
        mov_pos = db.execute(sql_mov + "m.gasto_id IS NULL AND m.caja_id = ? AND m.origen = 'gasto' "
                             "AND m.motivo = ? ORDER BY m.id LIMIT 1",
                             (gasto["caja_id"], f"Gasto: {motivo}")).fetchone()
        if mov_pos is not None:
            db.execute("UPDATE caja_movimientos SET gasto_id = ? WHERE id = ?", (gasto_id, mov_pos["id"]))
    debe_pos = efectivo and gasto["origen"] == "pos" and gasto["activo"]
    if mov_pos is not None and mov_pos["caja_estado"] != "abierta":
        # La caja ya se cerró: no se toca (el cierre ya se hizo con esa plata)
        if not debe_pos or abs((mov_pos["monto"] or 0) - gasto["monto"]) >= 0.5:
            return (f"La caja del POS #{mov_pos['caja_numero']} ya se cerró: la salida de "
                    "efectivo de este gasto quedó como estaba en ese cierre.")
        return ""
    if debe_pos and mov_pos is None:
        caja = caja_pos_abierta(db)
        if caja is None:
            return "No hay caja del POS abierta: este gasto no se descontó de ninguna caja."
        db.execute("UPDATE gastos SET caja_id = ? WHERE id = ?", (caja["id"], gasto_id))
        db.execute("INSERT INTO caja_movimientos (caja_id, fecha, tipo, forma_pago, monto, motivo, usuario_id, "
                   "usuario_nombre, creado_en, origen, gasto_id) "
                   "VALUES (?, ?, 'salida', 'efectivo', ?, ?, ?, ?, ?, 'gasto', ?)",
                   (caja["id"], ahora(), gasto["monto"], f"Gasto: {motivo}", usuario_id, usuario_nombre,
                    ahora(), gasto_id))
    elif debe_pos:
        db.execute("UPDATE caja_movimientos SET monto = ?, motivo = ? WHERE id = ?",
                   (gasto["monto"], f"Gasto: {motivo}", mov_pos["id"]))
    elif mov_pos is not None:
        # Se anuló o ya no sale de la caja del POS (y la caja sigue abierta): se quita la salida
        db.execute("DELETE FROM caja_movimientos WHERE id = ?", (mov_pos["id"],))
    return ""
