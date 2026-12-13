"""PRECIOS DE LA COMPETENCIA (versión 1.1.27).

PARA QUÉ
--------
Surgió con el Pond's C Pepino 50 g: el programa decía «PIERDE 1 %» y no había cómo
saber a cuánto lo venden los demás. Ahora, en la ficha del producto (pestaña
«💲 Competencia») se anota el precio que se vio en otro lado:
    cuánto · dónde (Locatel, la droguería de la esquina...) · cuándo
y el programa lo compara con el precio de uno.

DE DÓNDE SALEN LOS PRECIOS
--------------------------
Los anota la persona. El programa NO entra solo a las páginas a sacar precios
(cambian seguido y bloquean a los programas; y el precio de internet no es el de
Facatativá). Lo que sí hace es abrir la búsqueda en Google, Farmatodo, Locatel,
Éxito, Cruz Verde, La Rebaja o Novaventa con el nombre del producto, para mirar rápido.

QUÉ SE COMPARA
--------------
El precio de lo que el POS vende normalmente (la «presentación por defecto»: la unidad,
el sobre x 10, la caja x 30...). Cada precio guarda de qué presentación era (factor):
si se anotó «Caja x 30 a $30.000» y después el POS vende por unidad, se compara
$1.000 la unidad. Así nunca se compara una caja contra una tableta.

LA GANANCIA (igual que la ventana «i» y el aviso de la recepción)
----------------------------------------------------------------
Se calcula sobre el precio SIN IVA (el IVA es de la DIAN):
    ganancia % = (precio sin IVA − costo) ÷ precio sin IVA × 100
Costo = promedio de los lotes que se pueden vender; si no hay, la última compra;
si tampoco, el precio de compra de la ficha.

DÓNDE SE VE
-----------
  - Ficha del producto → pestaña «💲 Competencia» (anotar, ver, borrar, buscar en internet)
  - Reportes → «🏪 Precios vs competencia» (más caros, más baratos, donde se pierde, viejos)
  - Recepción → ventana Editar producto: el aviso «PIERDE / gana» dice también
    el precio de la competencia, si lo hay.
"""
from datetime import date, datetime
from urllib.parse import quote_plus

from flask import g, jsonify, render_template, request

from . import presentaciones as pres
from .audit import registrar
from .auth import login_required, roles_required
from .db import ahora, get_db
from .productos import bp as bp_productos
from .reportes import bp as bp_reportes

DIAS_VIEJO = 90           # un precio de la competencia de más de 3 meses hay que volver a mirarlo
TOLERANCIA = 3            # ± 3 % se considera «parecido» (ni más caro ni más barato)

# Dónde buscar (se abre en el navegador). {q} = nombre del producto.
# Se usa Google con «site:» porque las páginas de las tiendas cambian sus direcciones
# de búsqueda seguido; Google no.
BUSCADORES = [
    ("Google", "https://www.google.com/search?q={q}+precio+Colombia"),
    ("Google Shopping", "https://www.google.com/search?tbm=shop&q={q}"),
    ("Farmatodo", "https://www.google.com/search?q=site%3Afarmatodo.com.co+{q}"),
    ("Locatel", "https://www.google.com/search?q=site%3Alocatelcolombia.com+{q}"),
    ("Cruz Verde", "https://www.google.com/search?q=site%3Acruzverde.com.co+{q}"),
    ("La Rebaja", "https://www.google.com/search?q=site%3Alarebajavirtual.com+{q}"),
    ("Éxito", "https://www.google.com/search?q=site%3Aexito.com+{q}"),
    ("Novaventa", "https://www.google.com/search?q=site%3Anovaventa.com+{q}"),
]


def enlaces_busqueda(nombre):
    """[{"nombre": "Farmatodo", "url": "https://..."}] con el nombre del producto ya puesto."""
    q = quote_plus(nombre or "")
    return [{"nombre": n, "url": u.format(q=q)} for n, u in BUSCADORES]


# =====================================================================
# CÁLCULOS (sin pantallas: se pueden probar solos)
# =====================================================================
def tasa_iva(producto):
    """0.19 si el producto es gravado al 19 %; 0 si es excluido o exento."""
    if producto["iva_tipo"] == "gravado":
        return float(producto["iva_tarifa"] or 0) / 100
    return 0.0


def sin_iva(precio, tasa):
    return (precio or 0) / (1 + tasa) if tasa > 0 else (precio or 0)


def ganancia_pct(precio_con_iva, costo, tasa):
    """% de ganancia sobre el precio sin IVA. None si no se puede calcular."""
    base = sin_iva(precio_con_iva, tasa)
    if base <= 0 or not costo:
        return None
    return (base - costo) / base * 100


def presentacion_defecto(db, producto):
    """Lo que el POS vende normalmente: {"nombre", "factor", "precio"}."""
    opciones = pres.presentaciones_de([producto["id"]]).get(producto["id"], [])
    if not opciones:
        return {"nombre": "Unidad", "factor": 1.0, "precio": float(producto["precio_venta"] or 0)}
    defecto = pres.id_por_defecto(opciones, producto["venta_defecto_unidad_id"])
    for o in opciones:
        if o["id"] == defecto:
            return {"nombre": o["nombre"], "factor": float(o["factor"] or 1), "precio": float(o["precio"] or 0)}
    o = opciones[0]
    return {"nombre": o["nombre"], "factor": float(o["factor"] or 1), "precio": float(o["precio"] or 0)}


def costos_unitarios(db, ids=None):
    """{producto_id: costo de 1 unidad de inventario (sin IVA)}, para uno o muchos productos.

    Mismo orden que la ventana «i» del POS: promedio de lotes vendibles → última compra
    → precio de compra de la ficha.
    """
    hoy = date.today().isoformat()
    filtro, params = "", []
    if ids is not None:
        if not ids:
            return {}
        filtro = f" AND l.producto_id IN ({','.join('?' * len(ids))})"
        params = list(ids)
    costos = {}
    # 3) el de la ficha (el último recurso; se pisa con los de abajo si hay)
    sql_ficha = "SELECT id, precio_compra FROM productos WHERE COALESCE(precio_compra, 0) > 0"
    if ids is not None:
        sql_ficha += f" AND id IN ({','.join('?' * len(ids))})"
    for f in db.execute(sql_ficha, params):
        costos[f["id"]] = float(f["precio_compra"])
    # 2) la última compra aprobada y aceptada
    sql_compra = (
        "SELECT rl.producto_id, rl.costo_unitario FROM recepcion_lineas rl "
        "JOIN recepciones r ON r.id = rl.recepcion_id "
        "WHERE r.estado = 'aprobada' AND rl.resultado = 'aceptado' AND COALESCE(rl.costo_unitario, 0) > 0"
        + (f" AND rl.producto_id IN ({','.join('?' * len(ids))})" if ids is not None else "") +
        " ORDER BY r.fecha, r.id, rl.id")                 # la más reciente queda de última y gana
    for f in db.execute(sql_compra, params):
        costos[f["producto_id"]] = float(f["costo_unitario"])
    # 1) el promedio de los lotes que se pueden vender (pesado por cantidad)
    for f in db.execute(
            "SELECT l.producto_id, SUM(l.cantidad_disponible * l.costo_unitario) / SUM(l.cantidad_disponible) AS c "
            "FROM lotes l WHERE l.estado = 'disponible' AND l.cantidad_disponible > 0 "
            "AND (l.vencimiento IS NULL OR l.vencimiento = '' OR l.vencimiento >= ?) "
            "AND COALESCE(l.costo_unitario, 0) > 0" + filtro + " GROUP BY l.producto_id", [hoy] + params):
        if f["c"]:
            costos[f["producto_id"]] = float(f["c"])
    return costos


def dias_desde(fecha_txt):
    try:
        return (date.today() - date.fromisoformat((fecha_txt or "")[:10])).days
    except ValueError:
        return None


def precios_de(db, producto_id, limite=None):
    """Los precios anotados de un producto, del más reciente al más viejo."""
    sql = ("SELECT * FROM precios_competencia WHERE producto_id = ? ORDER BY fecha DESC, id DESC"
           + (f" LIMIT {int(limite)}" if limite else ""))
    return db.execute(sql, (producto_id,)).fetchall()


def comparar(nuestro_precio, factor_actual, precio_comp, factor_comp):
    """Pasa el precio de la competencia a la presentación de hoy y dice la diferencia.

    Devuelve (precio de la competencia en la presentación de hoy, diferencia % de NUESTRO
    precio contra el de ellos). Diferencia positiva = nosotros somos MÁS CAROS.
    """
    equivalente = precio_comp / (factor_comp or 1) * (factor_actual or 1)
    if equivalente <= 0:
        return equivalente, None
    return equivalente, (nuestro_precio - equivalente) / equivalente * 100


def estado_de(diferencia):
    """'caro', 'barato' o 'igual' (con una tolerancia de ± 3 %)."""
    if diferencia is None:
        return None
    if diferencia > TOLERANCIA:
        return "caro"
    if diferencia < -TOLERANCIA:
        return "barato"
    return "igual"


def resumen_producto(db, producto):
    """Lo que se muestra en la ficha y en la recepción para UN producto."""
    pd = presentacion_defecto(db, producto)
    tasa = tasa_iva(producto)
    costo_u = costos_unitarios(db, [producto["id"]]).get(producto["id"], 0)
    costo = costo_u * pd["factor"]
    filas = []
    for r in precios_de(db, producto["id"]):
        equivalente, dif = comparar(pd["precio"], pd["factor"], r["precio"], r["factor"])
        filas.append({
            "id": r["id"], "precio": r["precio"], "lugar": r["lugar"], "fecha": r["fecha"],
            "presentacion": r["presentacion"] or "", "factor": r["factor"], "nota": r["nota"] or "",
            "usuario": r["usuario_nombre"] or "", "dias": dias_desde(r["fecha"]),
            "equivalente": round(equivalente, 2), "diferencia": None if dif is None else round(dif, 1),
            "estado": estado_de(dif),
            # Si yo lo vendiera al precio de ellos, ¿cuánto ganaría?
            "ganancia_a_su_precio": None if not costo else
            (lambda x: None if x is None else round(x, 1))(ganancia_pct(equivalente, costo, tasa)),
        })
    gan = ganancia_pct(pd["precio"], costo, tasa)
    return {
        "presentacion": pd["nombre"], "factor": pd["factor"], "precio": pd["precio"],
        "costo": round(costo, 2), "ganancia": None if gan is None else round(gan, 1),
        "precios": filas, "ultimo": filas[0] if filas else None,
        "buscar": enlaces_busqueda(producto["nombre"]),
    }


# =====================================================================
# FICHA DEL PRODUCTO: ver, anotar y borrar precios (JSON, sin recargar la página)
# =====================================================================
def _producto(db, producto_id):
    return db.execute("SELECT * FROM productos WHERE id = ?", (producto_id,)).fetchone()


@bp_productos.route("/<int:prod_id>/competencia")
@login_required
def competencia_ver(prod_id):
    db = get_db()
    p = _producto(db, prod_id)
    if p is None:
        return jsonify({"ok": False, "error": "Ese producto no existe."}), 404
    lugares = [f["lugar"] for f in db.execute(
        "SELECT lugar, MAX(fecha) AS f FROM precios_competencia GROUP BY lugar ORDER BY f DESC LIMIT 30")]
    return jsonify({"ok": True, **resumen_producto(db, p), "lugares": lugares})


@bp_productos.route("/<int:prod_id>/competencia", methods=["POST"])
@login_required
@roles_required("administrador", "director_tecnico")
def competencia_anotar(prod_id):
    db = get_db()
    p = _producto(db, prod_id)
    if p is None:
        return jsonify({"ok": False, "error": "Ese producto no existe."}), 404
    # Precio: se acepta «22.600», «22600» o «$ 22.600»
    texto = (request.form.get("precio") or "").replace("$", "").replace(" ", "").replace(".", "").replace(",", ".")
    try:
        precio = float(texto)
    except ValueError:
        return jsonify({"ok": False, "error": "Escriba el precio en números (ej: 22600)."}), 400
    if precio <= 0:
        return jsonify({"ok": False, "error": "El precio debe ser mayor que 0."}), 400
    lugar = (request.form.get("lugar") or "").strip()[:80]
    if not lugar:
        return jsonify({"ok": False, "error": "Escriba dónde vio el precio (ej: Locatel)."}), 400
    fecha = (request.form.get("fecha") or "").strip() or date.today().isoformat()
    try:
        if date.fromisoformat(fecha) > date.today():
            return jsonify({"ok": False, "error": "La fecha no puede ser después de hoy."}), 400
    except ValueError:
        return jsonify({"ok": False, "error": "Fecha no válida."}), 400
    # Se guarda de QUÉ presentación es el precio (la que el POS vende hoy)
    pd = presentacion_defecto(db, p)
    cur = db.execute(
        "INSERT INTO precios_competencia (producto_id, precio, lugar, fecha, presentacion, factor, nota, "
        "usuario_nombre, creado_en) VALUES (?,?,?,?,?,?,?,?,?)",
        (prod_id, precio, lugar, fecha, pd["nombre"], pd["factor"],
         (request.form.get("nota") or "").strip()[:200] or None, g.user["nombre"], ahora()))
    db.commit()
    registrar("precio_competencia_anotado", "precios_competencia", cur.lastrowid,
              f"{p['nombre']}: {lugar} ${precio:,.0f} ({pd['nombre']}) el {fecha}".replace(",", "."))
    lugares = [f["lugar"] for f in db.execute(
        "SELECT lugar, MAX(fecha) AS f FROM precios_competencia GROUP BY lugar ORDER BY f DESC LIMIT 30")]
    return jsonify({"ok": True, **resumen_producto(db, p), "lugares": lugares})


@bp_productos.route("/competencia/<int:precio_id>/borrar", methods=["POST"])
@login_required
@roles_required("administrador", "director_tecnico")
def competencia_borrar(precio_id):
    db = get_db()
    fila = db.execute("SELECT * FROM precios_competencia WHERE id = ?", (precio_id,)).fetchone()
    if fila is None:
        return jsonify({"ok": False, "error": "Ese precio ya no existe."}), 404
    db.execute("DELETE FROM precios_competencia WHERE id = ?", (precio_id,))
    db.commit()
    registrar("precio_competencia_borrado", "precios_competencia", precio_id,
              f"{fila['lugar']} ${fila['precio']:,.0f} del {fila['fecha']}".replace(",", "."))
    p = _producto(db, fila["producto_id"])
    return jsonify({"ok": True, **resumen_producto(db, p)})


# =====================================================================
# REPORTE «🏪 Precios vs competencia»
# =====================================================================
FILTROS = {
    "todos": "Todos los que tienen precio de la competencia",
    "caros": "Más caros que la competencia",
    "baratos": "Más baratos que la competencia",
    "pierde": "Donde se pierde (precio por debajo del costo)",
    "viejos": f"Precios de la competencia de más de {DIAS_VIEJO} días (volver a mirar)",
}


def filas_reporte(db, filtro="todos"):
    """Una fila por producto. Para «pierde» salen TODOS los productos activos que pierden,
    tengan o no precio de la competencia."""
    # El último precio de la competencia de cada producto (y de cuántos lugares hay)
    ultimos = {}
    for r in db.execute(
            "SELECT pc.* FROM precios_competencia pc "
            "JOIN (SELECT producto_id, MAX(fecha || printf('%010d', id)) AS k FROM precios_competencia "
            "      GROUP BY producto_id) u ON u.producto_id = pc.producto_id "
            "AND (pc.fecha || printf('%010d', pc.id)) = u.k"):
        ultimos[r["producto_id"]] = r
    cuantos = {f["producto_id"]: f["n"] for f in db.execute(
        "SELECT producto_id, COUNT(DISTINCT lugar) AS n FROM precios_competencia GROUP BY producto_id")}
    if filtro == "pierde":
        productos = db.execute("SELECT * FROM productos WHERE activo = 1 ORDER BY nombre").fetchall()
    else:
        if not ultimos:
            return []
        marcas = ",".join("?" * len(ultimos))
        productos = db.execute(f"SELECT * FROM productos WHERE id IN ({marcas}) ORDER BY nombre",
                               list(ultimos)).fetchall()
    costos = costos_unitarios(db, None if filtro == "pierde" else list(ultimos))
    todas_pres = pres.presentaciones_de([p["id"] for p in productos])
    filas = []
    for p in productos:
        opciones = todas_pres.get(p["id"], [])
        defecto = pres.id_por_defecto(opciones, p["venta_defecto_unidad_id"]) if opciones else 0
        o = next((x for x in opciones if x["id"] == defecto), opciones[0] if opciones else None)
        nombre_pres = o["nombre"] if o else "Unidad"
        factor = float(o["factor"] or 1) if o else 1.0
        precio = float(o["precio"] or 0) if o else float(p["precio_venta"] or 0)
        tasa = tasa_iva(p)
        costo = costos.get(p["id"], 0) * factor
        gan = ganancia_pct(precio, costo, tasa)
        pierde = gan is not None and gan < 0
        r = ultimos.get(p["id"])
        equivalente = dif = None
        if r:
            equivalente, dif = comparar(precio, factor, r["precio"], r["factor"])
        estado = estado_de(dif)
        dias = dias_desde(r["fecha"]) if r else None
        viejo = dias is not None and dias > DIAS_VIEJO
        if filtro == "caros" and estado != "caro":
            continue
        if filtro == "baratos" and estado != "barato":
            continue
        if filtro == "pierde" and not pierde:
            continue
        if filtro == "viejos" and not viejo:
            continue
        filas.append({
            "id": p["id"], "codigo": p["codigo"], "nombre": p["nombre"],
            "presentacion": nombre_pres, "precio": precio, "costo": round(costo, 2),
            "ganancia": None if gan is None else round(gan, 1), "pierde": pierde,
            "lugar": r["lugar"] if r else None, "fecha": r["fecha"] if r else None, "dias": dias,
            "comp_precio": None if equivalente is None else round(equivalente, 2),
            "diferencia": None if dif is None else round(dif, 1), "estado": estado, "viejo": viejo,
            "lugares": cuantos.get(p["id"], 0),
            # Si lo vendiera al precio de ellos, ¿cuánto ganaría? (para saber si se puede igualar)
            "ganancia_a_su_precio": None if equivalente is None or not costo else
            (lambda x: None if x is None else round(x, 1))(ganancia_pct(equivalente, costo, tasa)),
        })
    # Lo más urgente primero: los que pierden, luego los más caros
    filas.sort(key=lambda f: (not f["pierde"], -(f["diferencia"] or 0)))
    return filas


@bp_reportes.route("/competencia")
@login_required
@roles_required("administrador", "director_tecnico")
def competencia_ver_reporte():
    db = get_db()
    filtro = request.args.get("filtro", "todos")
    if filtro not in FILTROS:
        filtro = "todos"
    filas = filas_reporte(db, filtro)
    # Las tarjetas de arriba (siempre con todos, para saber cuántos hay de cada cosa)
    todas = filas if filtro == "todos" else filas_reporte(db, "todos")
    tarjetas = {
        "con_precio": len(todas),
        "caros": sum(1 for f in todas if f["estado"] == "caro"),
        "baratos": sum(1 for f in todas if f["estado"] == "barato"),
        "viejos": sum(1 for f in todas if f["viejo"]),
        "pierde": len(filas) if filtro == "pierde" else len(filas_reporte(db, "pierde")),
    }
    return render_template("reportes/competencia.html", filas=filas, filtro=filtro, filtros=FILTROS,
                           tarjetas=tarjetas, dias_viejo=DIAS_VIEJO, tolerancia=TOLERANCIA,
                           hoy=datetime.now())
