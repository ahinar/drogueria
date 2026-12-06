"""LEER UNA FACTURA ELECTRÓNICA DE UN PROVEEDOR (archivo XML de la DIAN) — versión 1.1.24.

PARA QUÉ (pedido de Fernando)
-----------------------------
La recepción es lenta cuando la factura es larga: hay que digitar producto por
producto. Pero los proveedores mandan la factura electrónica al correo como un
.zip con un PDF y un XML. El XML trae TODO ordenado (formato «UBL 2.1» de la DIAN):
proveedor, número, fecha y, por cada producto, cantidad, costo e IVA. Algunos
(como FJM Inversiones) traen además el código de barras, el lote, el vencimiento
y el registro sanitario. Este archivo LEE ese XML y devuelve los datos limpios.
(La parte de emparejar con los productos de la droguería está en recepciones_xml.py.)

CÓMO ES EL XML (para aprender)
------------------------------
Lo que llega al correo es un «AttachedDocument» (un sobre). Adentro, como TEXTO,
viene la factura de verdad («Invoice»), y también la respuesta de la DIAN. Por
eso se lee dos veces: primero el sobre y luego el texto de la factura que trae.
Cada producto es un <cac:InvoiceLine>:
    <cbc:InvoicedQuantity>3.00</...>              → cantidad
    <cbc:LineExtensionAmount>56409</...>          → valor de la línea SIN IVA (ya con descuentos)
    <cac:TaxCategory><cbc:Percent>19.00</...>     → % de IVA (si no viene: sin IVA)
    <cac:Item>
      <cbc:Description>Pregabalina 75mg ...</...> → el nombre que le pone el proveedor
      <cac:SellersItemIdentification><cbc:ID>151680</...>   → el código del proveedor
      <cac:StandardItemIdentification><cbc:ID schemeID="010">770...</...>  → código de barras (GTIN)
      <cac:AdditionalItemProperty><cbc:Name>Código de barras</...><cbc:Value>770...</...>
    <cbc:Note>Lote: G010126 | Registro sanitario: INVIMA ... | Fecha de Vencimiento: 2028-01-30</...>

SEGURIDAD
---------
El archivo viene de afuera: no se aceptan XML con <!DOCTYPE> o <!ENTITY> (trucos
para colgar el programa), y un .zip solo se abre hasta un tamaño razonable.
"""
import io
import re
import zipfile
import xml.etree.ElementTree as ET
from datetime import date

NS = {
    "cbc": "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
    "cac": "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
}
MAX_XML = 8 * 1024 * 1024          # 8 MB: ninguna factura de verdad es más grande


class FacturaInvalida(Exception):
    """El archivo no es una factura electrónica que se pueda leer (el mensaje dice por qué)."""


def _xml_seguro(texto):
    """Convierte el texto en un árbol XML, rechazando los trucos peligrosos."""
    if isinstance(texto, bytes):
        texto = texto.decode("utf-8", "replace")
    if re.search(r"<!DOCTYPE|<!ENTITY", texto, re.I):
        raise FacturaInvalida("El archivo trae instrucciones que no se permiten (DOCTYPE/ENTITY).")
    try:
        return ET.fromstring(texto.encode("utf-8"))
    except ET.ParseError as e:
        raise FacturaInvalida(f"No es un XML válido ({e}).")


def _texto_del_archivo(contenido, nombre=""):
    """El texto del XML. Si es un .zip (como llega al correo), se saca el XML de adentro."""
    if contenido[:2] == b"PK" or (nombre or "").lower().endswith(".zip"):
        try:
            with zipfile.ZipFile(io.BytesIO(contenido)) as z:
                xmls = [i for i in z.infolist() if i.filename.lower().endswith(".xml")]
                if not xmls:
                    raise FacturaInvalida("El .zip no trae ningún archivo XML (solo sirve el XML, no el PDF).")
                if xmls[0].file_size > MAX_XML:
                    raise FacturaInvalida("El XML del .zip es demasiado grande.")
                return z.read(xmls[0])
        except zipfile.BadZipFile:
            raise FacturaInvalida("El .zip está dañado.")
    if len(contenido) > MAX_XML:
        raise FacturaInvalida("El archivo es demasiado grande para ser una factura.")
    return contenido


def _local(tag):
    """'{urn:...}Invoice' → 'Invoice' (el nombre sin el «namespace»)."""
    return tag.split("}", 1)[-1]


def _la_factura(raiz):
    """Devuelve el <Invoice>: o es el archivo mismo, o viene como texto dentro del sobre."""
    if _local(raiz.tag) == "Invoice":
        return raiz
    if _local(raiz.tag) == "AttachedDocument":
        for desc in raiz.iterfind(".//cac:Attachment/cac:ExternalReference/cbc:Description", NS):
            texto = (desc.text or "").strip()
            if "<Invoice" in texto[:2000]:
                return _xml_seguro(texto)
        raise FacturaInvalida("El archivo es de la DIAN pero no trae una factura de venta adentro.")
    if _local(raiz.tag) in ("CreditNote", "DebitNote"):
        raise FacturaInvalida("Ese archivo es una NOTA (crédito o débito), no una factura.")
    raise FacturaInvalida("El archivo no parece una factura electrónica.")


def _t(nodo, ruta):
    """El texto de un hijo (o '' si no está)."""
    x = nodo.find(ruta, NS) if nodo is not None else None
    return (x.text or "").strip() if x is not None and x.text else ""


def _num(texto):
    try:
        return float(texto)
    except (TypeError, ValueError):
        return 0.0


def solo_digitos(texto):
    return re.sub(r"\D", "", texto or "")


def _lote_y_vence(nota):
    """De «Lote: G010126 | ... | Fecha de Vencimiento: 2028-01-30» saca ('G010126', '2028-01-30')."""
    lote = re.search(r"lote\s*[:#]?\s*([^|;\n]+)", nota or "", re.I)
    vence = re.search(r"venc\w*\s*[:#]?\s*(\d{4}-\d{2}-\d{2}|\d{2}/\d{2}/\d{4})", nota or "", re.I)
    lote = lote.group(1).strip() if lote else ""
    vence = vence.group(1) if vence else ""
    if re.fullmatch(r"\d{2}/\d{2}/\d{4}", vence):          # 30/01/2028 → 2028-01-30
        d, m, a = vence.split("/")
        vence = f"{a}-{m}-{d}"
    return lote, vence


def limpiar_lote_y_vence(lote, vence, hoy=None):
    """Quita los datos «de relleno» que ponen algunos proveedores:
      - Lote «0», «N/A», «SIN LOTE»…  → vacío (hay que mirarlo en la caja).
      - Vencimiento a más de 8 años (ej. 2050-06-01) → vacío: no es real.
    Devuelve (lote, vence) y si se quitó algo.
    """
    hoy = hoy or date.today()
    quitado = False
    if re.fullmatch(r"0+|n/?a|s/?l|sin\s*lote|-+|\.", (lote or "").strip(), re.I):
        lote, quitado = "", True
    if vence:
        try:
            # (un vencimiento YA PASADO no se quita: la recepción tiene que verlo y rechazarlo)
            if int(vence[:4]) > hoy.year + 8:
                vence, quitado = "", True
        except ValueError:
            vence, quitado = "", True
    return lote, vence, quitado


def leer(contenido, nombre=""):
    """Lee la factura. Devuelve un diccionario listo para la pantalla de revisar:

    {"proveedor_nit": "901515179", "proveedor_nombre": "FJM INVERSIONES SAS",
     "numero": "FV64270", "fecha": "2026-12-05", "vence_pago": "2027-01-04",
     "cufe": "...", "total": 1059663.4, "notas": ["...descuento por pronto pago..."],
     "lineas": [{"n": 1, "descripcion": "...", "codigo_proveedor": "151680",
                 "codigo_barras": "7702184011621", "cantidad": 3.0, "costo": 18803.0,
                 "iva": 0.0, "lote": "G010126", "vence": "2028-01-30",
                 "registro": "INVIMA 2017M-0017645", "relleno": False}, ...]}
    """
    factura = _la_factura(_xml_seguro(_texto_del_archivo(contenido, nombre)))
    prov = factura.find("cac:AccountingSupplierParty/cac:Party", NS)
    nombre_prov = (_t(prov, "cac:PartyTaxScheme/cbc:RegistrationName")
                   or _t(prov, "cac:PartyLegalEntity/cbc:RegistrationName") or _t(prov, "cac:PartyName/cbc:Name"))
    nit = solo_digitos(_t(prov, "cac:PartyTaxScheme/cbc:CompanyID") or _t(prov, "cac:PartyLegalEntity/cbc:CompanyID"))
    lineas = []
    for ln in factura.iterfind("cac:InvoiceLine", NS):
        item = ln.find("cac:Item", NS)
        cantidad = _num(_t(ln, "cbc:InvoicedQuantity"))
        valor = _num(_t(ln, "cbc:LineExtensionAmount"))       # sin IVA, con los descuentos
        gratis = _t(ln, "cbc:FreeOfChargeIndicator").lower() == "true" or valor <= 0
        # Código de barras: el GTIN estándar (schemeID 010) o una «propiedad» que diga «barras»
        barras = ""
        for x in item.iterfind("cac:StandardItemIdentification/cbc:ID", NS) if item is not None else []:
            if x.get("schemeID") == "010" and (x.text or "").strip():
                barras = x.text.strip()
        registro = ""
        for prop in item.iterfind("cac:AdditionalItemProperty", NS) if item is not None else []:
            nombre_p, valor_p = _t(prop, "cbc:Name").lower(), _t(prop, "cbc:Value")
            if "barra" in nombre_p and not barras:
                barras = valor_p
            elif "registro" in nombre_p:
                registro = valor_p
        # Lote y vencimiento: en la nota de la línea, o en la forma «oficial» (ItemInstance)
        notas = " | ".join(x.text or "" for x in ln.iterfind("cbc:Note", NS))
        lote, vence = _lote_y_vence(notas)
        if item is not None and not lote:
            lote = _t(item, "cac:ItemInstance/cac:LotIdentification/cbc:LotNumberID")
            vence = vence or _t(item, "cac:ItemInstance/cac:LotIdentification/cbc:ExpiryDate")
        if not registro:
            m = re.search(r"registro\s*sanitario\s*:\s*([^|]+)", notas, re.I)
            registro = m.group(1).strip() if m else ""
        lote, vence, relleno = limpiar_lote_y_vence(lote, vence)
        if registro.strip().upper() in ("INVIMA", "N/A", "NA", "0"):
            registro = ""                                       # «INVIMA» solo no es un número
        porcentajes = [_num(x.text) for x in ln.iterfind(".//cac:TaxTotal/cac:TaxSubtotal/cac:TaxCategory/cbc:Percent", NS)]
        lineas.append({
            "n": len(lineas) + 1,
            "descripcion": _t(item, "cbc:Description") if item is not None else "",
            "codigo_proveedor": _t(item, "cac:SellersItemIdentification/cbc:ID") if item is not None else "",
            "codigo_barras": solo_digitos(barras) if barras and solo_digitos(barras) == barras.strip() else barras,
            "cantidad": cantidad,
            "costo": round(valor / cantidad, 2) if cantidad and not gratis else 0.0,
            "iva": max(porcentajes) if porcentajes else 0.0,
            "lote": lote, "vence": vence, "registro": registro,
            "relleno": relleno, "gratis": gratis,
        })
    if not lineas:
        raise FacturaInvalida("La factura no trae productos.")
    total = _num(_t(factura, "cac:LegalMonetaryTotal/cbc:PayableAmount"))
    return {
        "proveedor_nit": nit,
        "proveedor_nombre": nombre_prov,
        "numero": _t(factura, "cbc:ID"),
        "fecha": _t(factura, "cbc:IssueDate"),
        "vence_pago": _t(factura, "cac:PaymentMeans/cbc:PaymentDueDate"),
        # Medio de pago: 1 = contado, 2 = crédito (lista de la DIAN)
        "contado": _t(factura, "cac:PaymentMeans/cbc:ID") == "1",
        "cufe": _t(factura, "cbc:UUID"),
        "total": total,
        "notas": [n.text.strip() for n in factura.iterfind("cbc:Note", NS)
                  if n.text and re.search(r"descuento|pronto pago|valor a pagar", n.text, re.I)],
        "lineas": lineas,
    }
