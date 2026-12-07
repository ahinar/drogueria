"""DE LA DESCRIPCIÓN DE LA FACTURA A LA FICHA DEL PRODUCTO (versión 1.1.25, pedido de Fernando).

Dos ayudas para la pantalla «Revisar factura» (app/recepciones_xml.py), cuando un
producto de la factura NO se emparejó solo:

1. sugerir(db, descripcion) → los 2 o 3 productos de la droguería MÁS PARECIDOS.
   Ej. «Pregabalina 75mg Caja x30 cápsulas ECAR» → «PREGABALINA 75 MG CÁPSULA (ECAR)».
   Cómo: se parte la descripción en palabras (sin tildes ni mayúsculas), se buscan
   los productos que tengan la palabra principal y se les da PUNTOS por cada palabra
   que coincida (nombre, concentración, laboratorio). Si los NÚMEROS no coinciden
   (75 mg contra 150 mg) se le quitan puntos: es OTRO producto. NUNCA se escoge solo:
   salen como botones para que la persona toque el correcto.

2. adivinar(db, linea) → la ficha de un producto NUEVO, ya llena con lo que se pueda:
     «Pregabalina 75mg Caja x30 cápsulas ECAR» →
        nombre PREGABALINA 75MG CÁPSULAS · concentración 75 mg · forma Cápsula ·
        laboratorio ECAR (si existe en la lista) · se compra en «Caja x 30» (trae 30)
     y de la factura: código de barras, registro sanitario, IVA y costo.
   La ventana «Crear producto» sale con esto para REVISAR y corregir antes de guardar.
   El laboratorio y la forma solo se toman de las listas del programa (no se inventan).
"""
import re

from .nombres import sin_tildes

# Palabras que no ayudan a distinguir un producto (se ignoran al comparar)
VACIAS = {"caja", "cja", "cj", "x", "por", "de", "del", "la", "el", "con", "y", "en", "para", "und", "unds",
          "unidad", "unidades", "u", "tubo", "tb", "frasco", "fr", "fco", "pote", "sobre", "sb", "pack",
          "blister", "rollo", "gr", "g", "ml", "mg", "mcg", "cm", "yd", "dosis", "pague", "lleve"}
UNIDADES_MEDIDA = r"(?:mg|mcg|µg|g|gr|ml|ui|%|mg/ml|mg/5ml)"


def _plano(texto):
    """'Cápsulas 75MG' → 'capsulas 75mg' (sin tildes, en minúscula, espacios simples)."""
    return " ".join(sin_tildes(texto or "").lower().replace(",", ".").split())


def palabras(texto):
    """Las palabras que sirven para comparar (sin las vacías, de 2 letras o más)."""
    return [p for p in re.findall(r"[a-z0-9.]+", _plano(texto)) if len(p) >= 2 and p not in VACIAS]


def numeros(texto):
    """Los números de la descripción (75, 0.15...): si no coinciden, es otro producto."""
    return set(re.findall(r"\d+(?:\.\d+)?", _plano(texto)))


def sugerir(db, descripcion, limite=3):
    """Los productos más parecidos: [{id, codigo, nombre, concentracion, laboratorio, puntos}]."""
    mias = palabras(descripcion)
    letras = [p for p in mias if not p[0].isdigit() and len(p) >= 4]
    if not letras:
        return []
    # Candidatos: los que tienen alguna de las 2 primeras palabras «de letras» (casi siempre el principio activo)
    cond = " OR ".join(["LOWER(p.nombre) LIKE ?"] * min(2, len(letras)))
    candidatos = db.execute(
        "SELECT p.id, p.codigo, p.nombre, p.concentracion, "
        "(SELECT nombre FROM catalogos WHERE id = p.laboratorio_id) AS laboratorio "
        f"FROM productos p WHERE p.activo = 1 AND ({cond}) LIMIT 300",
        [f"%{w[:6]}%" for w in letras[:2]]).fetchall()
    nums_fact = numeros(descripcion)
    resultado = []
    for c in candidatos:
        texto = f"{c['nombre']} {c['concentracion'] or ''} {c['laboratorio'] or ''}"
        suyas = set(palabras(texto))
        # Una palabra coincide si es igual o si una empieza por la otra (capsula / capsulas)
        coinciden = sum(1 for w in mias if any(w == s or (len(w) >= 4 and len(s) >= 4 and
                                                          (w.startswith(s) or s.startswith(w))) for s in suyas))
        puntos = coinciden / max(len(mias), 1)
        nums_prod = numeros(texto)
        if nums_fact and nums_prod and not (nums_fact & nums_prod):
            puntos -= 0.5                     # 75 mg contra 150 mg: no es el mismo
        if puntos >= 0.3:
            resultado.append({"id": c["id"], "codigo": c["codigo"], "nombre": c["nombre"],
                              "concentracion": c["concentracion"] or "", "laboratorio": c["laboratorio"] or "",
                              "puntos": round(puntos, 2)})
    resultado.sort(key=lambda r: -r["puntos"])
    return resultado[:limite]


def _de_lista(db, tipo, texto):
    """El registro de la lista (laboratorio, forma) cuyo nombre aparece en el texto, o None.
    «capsulas» encuentra «Cápsula»; se prefiere el nombre más largo (Óvulo vaginal > Óvulo)."""
    plano = " " + re.sub(r"[^a-z0-9 ]", " ", _plano(texto)) + " "
    mejor = None
    for f in db.execute("SELECT id, nombre FROM catalogos WHERE tipo = ? AND activo = 1", (tipo,)):
        n = re.sub(r"[^a-z0-9 ]", " ", _plano(f["nombre"])).strip()
        if len(n) < 3:
            continue
        if re.search(r"\b" + re.escape(n) + r"(?:s|es)?\b", plano) and (mejor is None or len(n) > len(mejor[1])):
            mejor = (f, n)
    return mejor[0] if mejor else None


def trae_de(descripcion):
    """Cuántas unidades trae lo que se compra, según la descripción de la factura:
    «Caja x30» → 30 · «X21 Grageas» → 21 · «18MLX12SOB» → 12 · «X12U» → 12
    (no «Tubo X40 G» ni «X 10Ml», que son el peso o el contenido) → 1 si no se sabe."""
    plano = _plano(descripcion)
    m = (re.search(r"\b(?:caja|cja|cj|pack|bolsa|display)\s*x\s*(\d+)\b", plano)
         or re.search(r"x\s*(\d+)\s*(?:tabletas?|tab|capsulas?|caps?|grageas?|sobres?|sob|unidades|und|u|ovulos?|"
                      r"supositorios?|ampollas?|parches?)\b", plano))
    return int(m.group(1)) if m and int(m.group(1)) > 1 else 1


def adivinar(db, linea):
    """La ficha de un producto nuevo a partir de una línea de la factura (ver arriba)."""
    desc = " ".join((linea.get("descripcion") or "").split())
    # Concentración: «75mg», «0.15Mg/0.03 Mg», «325Mg+10Mg», «0.01»...
    # (no cuenta el contenido del empaque: «Tubo X40 G», «Frasco x120 ml» van después de una «x»)
    concentracion = ""
    for m in re.finditer(r"\d+(?:[.,]\d+)?\s*" + UNIDADES_MEDIDA + r"(?:\s*[/+]\s*\d+(?:[.,]\d+)?\s*"
                         + UNIDADES_MEDIDA + r"?)*(?![a-z])", desc, re.I):
        if not re.search(r"x\s*$", desc[:m.start()], re.I):
            concentracion = re.sub(r"(\d)\s*([a-zA-Zµ%])", r"\1 \2", m.group(0)).lower().replace(" /", "/")
            break
    trae = trae_de(desc)
    forma = _de_lista(db, "forma_farmaceutica", desc)
    lab = _de_lista(db, "laboratorio", desc)
    # El nombre: la descripción sin el laboratorio ni el «Caja x30» (lo demás se deja)
    nombre = desc
    if lab:
        nombre = re.sub(re.escape(lab["nombre"]), " ", nombre, flags=re.I)
    nombre = re.sub(r"\b(?:caja|cja|cj)\s*x\s*\d+\b", " ", nombre, flags=re.I)
    nombre = " ".join(nombre.split()).upper()
    iva = linea.get("iva") or 0
    return {
        "nombre": nombre,
        "concentracion": concentracion,
        "forma_id": forma["id"] if forma else "",
        "laboratorio_id": lab["id"] if lab else "",
        "trae": trae,
        "presentacion": f"Caja x {trae}" if trae > 1 else "",
        "codigo_barras": linea.get("codigo_barras") or "",
        "registro": linea.get("registro") or "",
        "iva": 19 if iva >= 12 else (5 if iva > 0 else 0),
        "costo": linea.get("costo") or 0,
        # ¿Maneja vencimiento? Si la factura trae vencimiento, o es medicamento (registro «M», o tiene forma)
        "maneja_vencimiento": bool(linea.get("vence") or forma
                                   or re.search(r"\d{4}M-", linea.get("registro") or "")),
    }
