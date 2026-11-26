"""¿QUIÉN TIENE ESTE CÓDIGO DE BARRAS? (versión 1.1.21)

EL PROBLEMA (lo encontró Fernando)
----------------------------------
Al ponerle un código de barras a un producto, el programa decía «Ese código de
barras ya lo tiene otro producto»... pero al escanearlo en el POS, en la
Recepción o en la lista de Productos, no aparecía ninguno.

¿Por qué? Las búsquedas solo muestran productos ACTIVOS, pero la revisión de
«código repetido» mira TODOS, también los DESACTIVADOS. Y el aviso no decía
cuál era. El código lo tenía un producto desactivado (o la caja/sobre de uno).

LA SOLUCIÓN
-----------
  - dueno(db, codigo, producto_id) → dice QUIÉN lo tiene: nombre, si está
    desactivado y si es el código del producto o de una presentación (caja...).
  - texto(d) → el aviso para la pantalla, con el nombre y «(desactivado)».
  - quitar(db, codigo, para_producto_id) → se lo quita a los demás, para poder
    ponérselo al producto que se está editando (botón «Quitárselo y ponérselo
    a este» en la ventana Editar producto). Queda anotado en la bitácora.

Un código de barras puede estar en DOS lugares de la base de datos:
  productos.codigo_barras                 → el de la unidad (la tableta, el frasco)
  producto_presentaciones.codigo_barras   → el de la caja o el sobre
"""


def dueno(db, codigo, producto_id=None):
    """¿Qué OTRO producto tiene ya este código? Devuelve un diccionario o None.

    producto_id = el producto que se está editando (ese no cuenta: puede tener su propio código).

    Ejemplo de respuesta:
      {"producto_id": 15, "nombre": "ACETAMINOFÉN 500 MG", "activo": False,
       "presentacion": "CAJA X 30"}      ← presentacion = None si es el código del producto
    """
    codigo = (codigo or "").strip()
    if not codigo:
        return None
    # 1) ¿Es el código de la unidad de otro producto?
    fila = db.execute(
        "SELECT id, nombre, activo FROM productos WHERE codigo_barras = ? AND id IS NOT ? "
        "ORDER BY activo DESC LIMIT 1", (codigo, producto_id)).fetchone()
    if fila:
        return {"producto_id": fila["id"], "nombre": fila["nombre"], "activo": bool(fila["activo"]),
                "presentacion": None, "codigo": codigo}
    # 2) ¿Es el código de la caja o el sobre de otro producto?
    fila = db.execute(
        "SELECT p.id, p.nombre, p.activo, um.nombre AS unidad FROM producto_presentaciones pp "
        "JOIN productos p ON p.id = pp.producto_id "
        "LEFT JOIN unidades_medida um ON um.id = pp.unidad_id "
        "WHERE pp.codigo_barras = ? AND pp.producto_id IS NOT ? "
        "ORDER BY p.activo DESC LIMIT 1", (codigo, producto_id)).fetchone()
    if fila:
        return {"producto_id": fila["id"], "nombre": fila["nombre"], "activo": bool(fila["activo"]),
                "presentacion": fila["unidad"] or "una presentación", "codigo": codigo}
    return None


def texto(d):
    """El aviso para la pantalla. Ej.:
    «El código de barras 7702 ya lo tiene ACETAMINOFÉN 500 MG (desactivado), en su CAJA X 30.»
    """
    donde = f", en su {d['presentacion']}" if d.get("presentacion") else ""
    apagado = " (desactivado: por eso no sale al buscarlo)" if not d["activo"] else ""
    return f"El código de barras {d['codigo']} ya lo tiene «{d['nombre']}»{apagado}{donde}."


def para_json(d):
    """Lo que necesita la ventana para mostrar el botón «Quitárselo y ponérselo a este»."""
    return {"codigo": d["codigo"], "nombre": d["nombre"], "activo": d["activo"],
            "presentacion": d["presentacion"]}


def desactivado(db, codigo):
    """Si el código es de un producto DESACTIVADO (y de ninguno activo), el aviso para el
    buscador del POS o la Recepción. Si no, None (el código no existe o es de uno activo)."""
    d = dueno(db, codigo)
    if d and not d["activo"]:
        return (f"El código {d['codigo']} es de «{d['nombre']}», que está DESACTIVADO. "
                "Actívelo en Productos (filtro «Solo inactivos») o quíteselo y póngaselo al producto correcto.")
    return None


def quitar(db, codigo, para_producto_id):
    """Le quita el código a TODOS los demás productos (y a sus cajas/sobres).

    No hace commit: lo hace quien llama, junto con lo demás. Devuelve los nombres a quienes
    se les quitó (para el aviso y la bitácora).
    """
    codigo = (codigo or "").strip()
    if not codigo:
        return []
    nombres = [r["nombre"] for r in db.execute(
        "SELECT nombre FROM productos WHERE codigo_barras = ? AND id IS NOT ? "
        "UNION SELECT p.nombre FROM producto_presentaciones pp JOIN productos p ON p.id = pp.producto_id "
        "WHERE pp.codigo_barras = ? AND pp.producto_id IS NOT ?",
        (codigo, para_producto_id, codigo, para_producto_id))]
    db.execute("UPDATE productos SET codigo_barras = NULL WHERE codigo_barras = ? AND id IS NOT ?",
               (codigo, para_producto_id))
    db.execute("UPDATE producto_presentaciones SET codigo_barras = NULL "
               "WHERE codigo_barras = ? AND producto_id IS NOT ?", (codigo, para_producto_id))
    return nombres
