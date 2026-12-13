"""FOTO DEL PRODUCTO POR CÓDIGO DE BARRAS (versión 1.1.16).

PARA QUÉ
--------
En la ficha del producto, el botón «🔎 Buscar foto» toma el código de barras y
busca una foto en internet, para no tener que tomarla con el celular.

DÓNDE BUSCA
-----------
En las bases de datos ABIERTAS y gratuitas de «Open Facts» (las arma la gente,
como Wikipedia, y no piden clave):
  - Open Food Facts      → alimentos, dulces, bebidas, suplementos
  - Open Beauty Facts    → cremas, champú, desodorantes, cuidado personal
  - Open Products Facts  → otros productos (pañales, aseo...)

OJO (para no crear falsas esperanzas): los MEDICAMENTOS casi nunca están ahí.
Funciona sobre todo con la parte de miscelánea, dulcería y cuidado personal.
Si no encuentra nada, se sigue subiendo la foto a mano como siempre.

VERSIÓN 1.1.27 (Fernando: «todo me sale No se encontró»)
-----------------------------------------------------------
Se probó con el Pond's C Pepino 50 g (7501056326265): SÍ estaba en Open Food Facts
con foto, pero a veces el programa decía «No se encontró». Dos razones:
  1. Cualquier falla (la página se demoró más de 8 s, respondió «ocupada», error de
     conexión...) terminaba en el mismo mensaje «No se encontró». Ahora se espera más,
     se reintenta una vez, y si no se pudo, el mensaje dice la CAUSA REAL de cada página.
  2. Las tres bases ya comparten los datos: Open Beauty Facts responde «está en la
     otra» ("product found with a different product type: food"). Ahora se va a buscar
     a la que dice.
Además, la foto ya no se pone sola: el programa COMPARA el nombre que tiene la base
con el nombre del producto (parecido()) y la muestra como SUGERENCIA para que la
persona decida (son fotos que toma la gente con el celular: a veces no sirven).

CÓMO LLEGA LA FOTO AL PRODUCTO
------------------------------
El servidor baja la foto y se la entrega a la página; la página la pone en el
campo «Cambiar imagen» como si la hubieran escogido a mano. Así se GUARDA con
el botón Guardar de siempre (misma revisión y mismo tamaño que una foto normal),
y si no le gusta, simplemente no guarda.
"""
import json
import re
import time
import unicodedata
import urllib.error
import urllib.request

# Las tres bases (y a qué tipo de producto corresponde cada una, para el «está en la otra»)
FUENTES = [
    ("Open Food Facts", "https://world.openfoodfacts.org/api/v2/product/{codigo}.json", "food"),
    ("Open Beauty Facts", "https://world.openbeautyfacts.org/api/v2/product/{codigo}.json", "beauty"),
    ("Open Products Facts", "https://world.openproductsfacts.org/api/v2/product/{codigo}.json", "product"),
]
# Solo los datos que se necesitan: así la respuesta es pequeña y llega más rápido
CAMPOS = "?fields=product_name,product_name_es,brands,quantity,image_front_url,image_url,selected_images"
ESPERA = 20                      # segundos máximo por consulta (antes 8: a veces no alcanzaba)
PAUSA_REINTENTO = 1.5            # segundos antes de volver a intentar
PESO_MAXIMO = 5 * 1024 * 1024    # no bajar fotos de más de 5 MB
# Open Facts pide que cada programa se identifique: «NombreApp/Versión (contacto)»
CABECERAS = {"User-Agent": "FervifarmaPOS/1.1.27 (drogueria Fervifarma, Facatativa Colombia; "
                           "https://github.com/ahinar/drogueria)"}


def codigo_valido(codigo):
    """Solo números, de 8 a 14 cifras (EAN-8, UPC, EAN-13, GTIN-14)."""
    return bool(re.fullmatch(r"\d{8,14}", codigo or ""))


def _bajar(url, maximo=PESO_MAXIMO):
    """Baja una dirección de internet y devuelve los bytes (lanza error si falla)."""
    with urllib.request.urlopen(urllib.request.Request(url, headers=CABECERAS), timeout=ESPERA) as r:
        datos = r.read(maximo + 1)
    if len(datos) > maximo:
        raise ValueError("la foto pesa demasiado")
    return datos


def _causa(error):
    """Traduce un error de internet a palabras: «se demoró», «respondió error 503»…"""
    if isinstance(error, urllib.error.HTTPError):
        if error.code == 429:
            return "dijo que hay muchas consultas (error 429)"
        if error.code >= 500:
            return f"está ocupada o en mantenimiento (error {error.code})"
        return f"respondió error {error.code}"
    texto = str(getattr(error, "reason", error)).lower()
    if "timed out" in texto or "timeout" in texto or isinstance(error, TimeoutError):
        return f"se demoró más de {ESPERA} segundos"
    if "certificate" in texto or "ssl" in texto:
        return "problema con el certificado de seguridad de la conexión"
    if "getaddrinfo" in texto or "name or service" in texto or "nodename" in texto:
        return "no hay internet (no se encontró la página)"
    return f"falló la conexión ({str(getattr(error, 'reason', error))[:80]})"


def _vale_reintentar(error):
    """Solo se reintenta si fue algo pasajero: demora, «ocupada» o conexión cortada."""
    if isinstance(error, urllib.error.HTTPError):
        return error.code == 429 or error.code >= 500
    return True


def _bajar_con_reintento(url, maximo=PESO_MAXIMO):
    """Como _bajar, pero si falla por algo pasajero espera un momento y prueba otra vez."""
    try:
        return _bajar(url, maximo)
    except Exception as e:
        if not _vale_reintentar(e) or (isinstance(e, urllib.error.HTTPError) and e.code == 404):
            raise
        time.sleep(PAUSA_REINTENTO)
        return _bajar(url, maximo)


def _url_foto(producto):
    """De la ficha de Open Facts, la mejor foto: la del frente (en español si hay)."""
    for clave in ("image_front_url", "image_url"):
        if producto.get(clave):
            return producto[clave]
    fotos = (producto.get("selected_images") or {}).get("front", {}).get("display", {})
    return fotos.get("es") or next(iter(fotos.values()), None)


def _otra_base(ficha):
    """Si la base dice «está en la otra» ("product found with a different product type: food"),
    devuelve el tipo ("food", "beauty", "product", "petfood"); si no, None."""
    m = re.search(r"different product type:\s*(\w+)", str(ficha.get("status_verbose", "")))
    return m.group(1).lower() if m else None


def buscar_foto(codigo):
    """Busca la foto en las 3 fuentes, en orden.

    Devuelve un diccionario:
      encontrada: {"ok": True, "foto": bytes, "fuente": "Open Food Facts", "nombre": "Galletas...",
                   "marca": "...", "cantidad": "50 g"}
      no:         {"ok": False, "error": "por qué", "detalle": ["Open Food Facts: se demoró...", ...]}
    """
    codigo = (codigo or "").strip()
    if not codigo_valido(codigo):
        return {"ok": False, "error": "El código de barras debe tener solo números (de 8 a 14).", "detalle": []}

    detalle = []          # lo que pasó en cada página (para el mensaje y para el diagnóstico)
    respondio = False     # alguna página contestó (aunque sea «no lo tengo»): sí hay internet
    sin_foto = None       # el producto existe pero nadie le ha subido foto
    pendientes = list(FUENTES)
    ya_vistas = set()
    while pendientes:
        fuente, plantilla, tipo = pendientes.pop(0)
        if fuente in ya_vistas:
            continue
        ya_vistas.add(fuente)
        try:
            ficha = json.loads(_bajar_con_reintento(plantilla.format(codigo=codigo) + CAMPOS).decode("utf-8"))
            respondio = True
        except urllib.error.HTTPError as e:
            respondio = True                          # la página contestó: sí hay internet
            if e.code == 404:
                # Con 404 también puede venir el «está en la otra»: se lee lo que mandó
                try:
                    ficha = json.loads(e.read().decode("utf-8"))
                except Exception:
                    detalle.append(f"{fuente}: no lo tiene")
                    continue
            else:
                detalle.append(f"{fuente}: {_causa(e)}")
                continue
        except Exception as e:
            detalle.append(f"{fuente}: {_causa(e)}")
            continue
        otra = _otra_base(ficha)
        if otra:                                      # «está en la otra»: se busca allá primero
            detalle.append(f"{fuente}: dice que está en la base de tipo «{otra}»")
            for f in FUENTES:
                if f[2] == otra and f[0] not in ya_vistas:
                    pendientes.insert(0, f)
            continue
        producto = ficha.get("product") or {}         # (si no lo tiene, viene vacío o con status 0)
        if not producto or not ficha.get("status", 1):
            detalle.append(f"{fuente}: no lo tiene")
            continue
        nombre = producto.get("product_name_es") or producto.get("product_name") or ""
        url = _url_foto(producto)
        if not url:
            detalle.append(f"{fuente}: lo tiene («{nombre}») pero sin foto")
            sin_foto = sin_foto or nombre or "sin nombre"
            continue
        try:
            foto = _bajar_con_reintento(url)
        except Exception as e:
            detalle.append(f"{fuente}: lo tiene, pero la foto no bajó: {_causa(e)}")
            continue
        return {"ok": True, "foto": foto, "fuente": fuente, "nombre": nombre,
                "marca": producto.get("brands") or "", "cantidad": producto.get("quantity") or "",
                "detalle": detalle}

    # ---- No hubo foto: se explica el porqué de verdad ----
    fallas = [d for d in detalle if "no lo tiene" not in d and "está en la base" not in d and "sin foto" not in d]
    if not respondio:
        error = "No se pudo conectar a internet para buscar la foto. " + "; ".join(detalle)
    elif sin_foto:
        error = (f"El producto sí está en la base («{sin_foto}»), pero nadie le ha subido foto. "
                 "Búsquela en Google Imágenes o tómela con el celular.")
    elif fallas:
        error = ("No se pudo revisar bien: " + "; ".join(fallas) +
                 ". Intente de nuevo en un momento.")
    else:
        error = ("No se encontró foto para ese código. Los medicamentos casi nunca están en estas bases; "
                 "búsquela en Google Imágenes o tome la foto con el celular.")
    return {"ok": False, "error": error, "detalle": detalle}


# =====================================================================
# ¿LA FOTO ES DE ESTE PRODUCTO? (comparar nombres)
# =====================================================================
# La base dice «Crema pons C 50g» y la ficha dice «PONDS UNL C EXTRACTO DE PEPINO X 50G».
# Se comparan las palabras, aceptando:
#   - mayúsculas, tildes y signos distintos (Pond's = PONDS)
#   - una palabra que empieza por la otra (capsula / capsulas)
#   - un error de escritura de UNA letra en palabras largas (pons / ponds)
# y se revisa que los NÚMEROS coincidan (50 g no es lo mismo que 100 g).
VACIAS_FOTO = {"de", "del", "la", "el", "los", "las", "con", "y", "en", "para", "por", "x", "und",
               "unidad", "unidades", "the", "and", "with", "of"}


def _plano(texto):
    """minúsculas, sin tildes y sin signos: «Pond's» → «ponds», «50g» → «50 g»."""
    t = unicodedata.normalize("NFKD", texto or "").encode("ascii", "ignore").decode().lower()
    t = t.replace("'", "").replace("´", "")
    t = re.sub(r"(\d)([a-z])", r"\1 \2", t)         # 50g → 50 g
    t = re.sub(r"([a-z])(\d)", r"\1 \2", t)         # x50 → x 50
    return t


def _palabras(texto):
    return [p for p in re.findall(r"[a-z]+|\d+(?:[.,]\d+)?", _plano(texto))
            if p not in VACIAS_FOTO and (len(p) >= 3 or p[0].isdigit())]


def _una_letra_de_diferencia(a, b):
    """True si a y b se diferencian en una sola letra (sobra, falta o cambia una)."""
    if abs(len(a) - len(b)) > 1:
        return False
    if len(a) > len(b):
        a, b = b, a
    i = j = diferencias = 0
    while i < len(a) and j < len(b):
        if a[i] != b[j]:
            diferencias += 1
            if diferencias > 1:
                return False
            if len(a) == len(b):
                i += 1                                  # cambia una letra
            j += 1                                      # (o sobra una en b)
        else:
            i += 1
            j += 1
    return diferencias + (len(b) - j) <= 1


def _coinciden(a, b):
    if a == b:
        return True
    if a[0].isdigit() or b[0].isdigit():
        return a.replace(",", ".") == b.replace(",", ".")
    if len(a) >= 4 and len(b) >= 4 and (a.startswith(b) or b.startswith(a)):
        return True
    return len(a) >= 4 and len(b) >= 4 and _una_letra_de_diferencia(a, b)


def parecido(nombre_base, nombre_ficha, marca_base=""):
    """¿Se parece el nombre de la base al de la ficha?

    Devuelve (puntos de 0 a 1, veredicto): veredicto «si», «dudoso» o «no».
    """
    suyas = _palabras(f"{nombre_base} {marca_base}")
    mias = _palabras(nombre_ficha)
    if not suyas or not mias:
        return 0.0, "dudoso"
    # De las palabras de la base, ¿cuántas están en la ficha?
    base_unicas = list(dict.fromkeys(suyas))
    coinciden = sum(1 for w in base_unicas if any(_coinciden(w, m) for m in mias))
    puntos = coinciden / len(base_unicas)
    # Los números mandan: si los dos tienen números y ninguno coincide, es otro tamaño
    nums_base = {w for w in base_unicas if w[0].isdigit()}
    nums_mios = {w for w in mias if w[0].isdigit()}
    if nums_base and nums_mios and not (nums_base & nums_mios):
        puntos -= 0.4
    puntos = max(0.0, min(1.0, puntos))
    veredicto = "si" if puntos >= 0.5 else ("dudoso" if puntos >= 0.25 else "no")
    return round(puntos, 2), veredicto
