"""FOTOS EN LOTE (versión 1.1.27).

PARA QUÉ
--------
Buscar de una vez la foto de TODOS los productos que no tienen foto y sí tienen
código de barras, en vez de entrar a la ficha de cada uno.

CÓMO FUNCIONA
-------------
1. La página /productos/fotos-lote muestra la lista de productos sin foto.
2. Al darle «Empezar», la PÁGINA (static/js/fotos_lote.js) va uno por uno, despacio
   (una consulta cada segundo y medio, para no abusar de las bases gratuitas), usando
   la misma búsqueda del botón «🔎 Buscar foto» de la ficha (productos.api_foto_codigo).
3. Cada producto queda en uno de tres grupos:
     ✅ coincide   → el nombre de la base se parece al del producto
     ⚠️ dudosa     → encontró foto, pero el nombre no se parece: mire bien
     ✖ sin foto    → no está en las bases (casi todos los medicamentos)
4. NINGUNA foto se guarda sola: se ve la miniatura y se le da «Usar» (o «Usar todas
   las que coinciden»). Así se manda a guardar_foto() de aquí abajo.
"""
from flask import jsonify, render_template, request

from .audit import registrar
from .auth import login_required, roles_required
from .db import get_db
from .productos import bp
from .utils_imagenes import eliminar_imagen, guardar_imagen

LIMITE = 600      # máximo de productos por vuelta (para que la página no quede gigante)


@bp.route("/fotos-lote")
@login_required
@roles_required("administrador", "director_tecnico")
def fotos_lote():
    """Lista de productos activos SIN foto que tienen un código de barras de solo números."""
    filas = get_db().execute(
        "SELECT id, codigo, nombre, codigo_barras FROM productos "
        "WHERE activo = 1 AND (imagen IS NULL OR imagen = '') "
        "AND codigo_barras IS NOT NULL AND LENGTH(TRIM(codigo_barras)) BETWEEN 8 AND 14 "
        "AND TRIM(codigo_barras) NOT GLOB '*[^0-9]*' "
        "ORDER BY nombre LIMIT ?", (LIMITE,)).fetchall()
    sin_codigo = get_db().execute(
        "SELECT COUNT(*) FROM productos WHERE activo = 1 AND (imagen IS NULL OR imagen = '') "
        "AND (codigo_barras IS NULL OR TRIM(codigo_barras) = '')").fetchone()[0]
    return render_template("productos/fotos_lote.html", productos=filas, sin_codigo=sin_codigo,
                           limite=LIMITE)


@bp.route("/<int:prod_id>/foto", methods=["POST"])
@login_required
@roles_required("administrador", "director_tecnico")
def guardar_foto(prod_id):
    """Guarda la foto que manda la página de fotos en lote (campo «imagen»)."""
    db = get_db()
    producto = db.execute("SELECT id, nombre, imagen FROM productos WHERE id = ?", (prod_id,)).fetchone()
    if producto is None:
        return jsonify({"ok": False, "error": "Ese producto no existe."}), 404
    ruta, error = guardar_imagen(request.files.get("imagen"), "productos", max_px=1200,
                                 max_bytes=5 * 1024 * 1024)
    if not ruta:
        return jsonify({"ok": False, "error": error or "No se pudo guardar la foto."}), 400
    if producto["imagen"]:
        eliminar_imagen(producto["imagen"])           # (por si alguien le puso una mientras tanto)
    db.execute("UPDATE productos SET imagen = ? WHERE id = ?", (ruta, prod_id))
    db.commit()
    registrar("producto_foto_lote", "productos", prod_id,
              f"Foto puesta desde «Fotos en lote» ({request.form.get('fuente', 'internet')})")
    return jsonify({"ok": True, "ruta": ruta})
