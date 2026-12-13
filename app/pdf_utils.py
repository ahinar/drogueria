"""Utilidades para generar encabezados de PDFs con logo y datos del negocio."""

from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import cm
from reportlab.platypus import Image, Paragraph, Table, TableStyle


# =====================================================================
# MISMO ASPECTO EN TODOS LOS PDF (actas, reportes, inventario...)
#   - encabezado_pdf(): logo, datos del negocio y título (arriba)
#   - pie_de_pagina():  "Página N · impreso el ... por ..." (abajo, en todas las hojas)
#   - estilo_tabla():   tablas con el mismo encabezado de color y rayado
#   - estilos_pdf():    los estilos de texto de siempre: celda, normal, sub y h (1.1.15)
# Los colores son los del tema "Verde salud" (static/css/temas.css).
# =====================================================================
COLOR_MARCA = colors.HexColor("#0F766E")        # --acento
COLOR_MARCA_FUERTE = colors.HexColor("#115E59")  # --acento-fuerte
COLOR_MARCA_SUAVE = colors.HexColor("#E6F3F1")   # --acento-suave
COLOR_TEXTO = colors.HexColor("#13201D")         # --texto
COLOR_SUAVE = colors.HexColor("#5B6B66")         # --texto-suave
COLOR_BORDE = colors.HexColor("#D5DEDB")
COLOR_RAYADO = colors.HexColor("#F7FAF9")


def estilos_pdf(celda=9, interlineado=12):
    """Estilos de texto que repetían casi todos los PDF (versión 1.1.15).

        celda  -> texto dentro de las tablas (tamaño "celda", interlineado "interlineado")
        normal -> párrafos
        sub    -> línea gris pequeña (explicaciones)
        h      -> título de una sección
    """
    from reportlab.lib.styles import getSampleStyleSheet
    base = getSampleStyleSheet()
    return {
        "celda": ParagraphStyle("Celda", parent=base["Normal"], fontSize=celda, leading=interlineado),
        "normal": ParagraphStyle("Normal2", parent=base["Normal"], fontSize=9.5, leading=13),
        "sub": ParagraphStyle("Sub", parent=base["Normal"], fontSize=9, textColor=COLOR_SUAVE),
        "h": ParagraphStyle("H", parent=base["Normal"], fontSize=10.5, spaceBefore=10, spaceAfter=4),
    }


def estilo_tabla(extra=None, cabecera=True):
    """Estilo común de las tablas de los PDF. `extra` = reglas propias de esa tabla."""
    reglas = [
        ("FONTSIZE", (0, 0), (-1, -1), 8.5),
        ("GRID", (0, 0), (-1, -1), 0.4, COLOR_BORDE),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("ROWBACKGROUNDS", (0, 1 if cabecera else 0), (-1, -1), [colors.white, COLOR_RAYADO]),
    ]
    if cabecera:
        reglas += [("BACKGROUND", (0, 0), (-1, 0), COLOR_MARCA_SUAVE),
                   ("TEXTCOLOR", (0, 0), (-1, 0), COLOR_MARCA_FUERTE),
                   ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold")]
    return TableStyle(reglas + list(extra or []))


def pie_de_pagina(canvas, doc):
    """Pie de TODAS las hojas: nombre del negocio, quién y cuándo imprimió, y número de página.

    Se usa así:  doc.build(elementos, onFirstPage=pie_de_pagina, onLaterPages=pie_de_pagina)
    """
    from datetime import datetime
    from flask import g, has_request_context
    from .configuracion import obtener_config
    try:
        config = obtener_config()
        negocio = config.get("nombre_comercial") or config.get("razon_social") or "Droguería"
    except Exception:
        negocio = "Droguería"
    usuario = ""
    if has_request_context() and getattr(g, "user", None):
        usuario = f" por {g.user['nombre']}"
    ancho, _alto = doc.pagesize
    canvas.saveState()
    canvas.setStrokeColor(COLOR_BORDE)
    canvas.setLineWidth(0.5)
    y = doc.bottomMargin - 0.35 * cm
    canvas.line(doc.leftMargin, y + 0.3 * cm, ancho - doc.rightMargin, y + 0.3 * cm)
    canvas.setFont("Helvetica", 7)
    canvas.setFillColor(COLOR_SUAVE)
    canvas.drawString(doc.leftMargin, y, negocio)
    canvas.drawCentredString(ancho / 2, y, f"Impreso el {datetime.now():%d/%m/%Y %H:%M}{usuario}")
    # Versión 1.1.27: si el PDF se arma con construir_pdf(), el «Página N de M» lo escribe
    # CanvasNumerado al final (cuando ya se sabe cuántas hojas son). Si no, se pone aquí.
    if not getattr(canvas, "numera_paginas", False):
        canvas.drawRightString(ancho - doc.rightMargin, y, f"Página {doc.page}")
    canvas.restoreState()


def encabezado_pdf(config, titulo_pdf, subtitulo_extra=None, con_datos_negocio=False):
    """Devuelve una lista de flowables para el encabezado del PDF.

    Uso:
        elementos = []
        elementos.extend(encabezado_pdf(config, "ACTA DE RECEPCIÓN TÉCNICA N° REC-0001"))
        ...
        construir_pdf(doc, elementos)

    Versión 1.1.27: el logo y los datos del negocio (NIT, dirección, teléfono) ya NO van aquí:
    los pinta el MEMBRETE de construir_pdf() arriba de TODAS las hojas. Aquí queda solo el
    título del documento. (con_datos_negocio=True deja el encabezado viejo completo, por si
    algún PDF se arma sin construir_pdf.)
    """
    elementos = []
    if not con_datos_negocio:
        doc_style = ParagraphStyle("doc_titulo", fontSize=12, leading=15, textColor=COLOR_TEXTO,
                                   alignment=1, spaceBefore=2, spaceAfter=3)
        sub_style = ParagraphStyle("sub_emp", fontSize=8.5, leading=11, textColor=COLOR_SUAVE, alignment=1)
        elementos.append(Paragraph(f"<b>{titulo_pdf}</b>", doc_style))
        if subtitulo_extra:
            elementos.append(Paragraph(subtitulo_extra, sub_style))
        return elementos

    # Estilos
    titulo_style = ParagraphStyle(
        "titulo_emp", fontSize=13,
        textColor=COLOR_MARCA, spaceAfter=2,
        alignment=1,
    )
    sub_style = ParagraphStyle(
        "sub_emp", fontSize=8.5,
        textColor=COLOR_SUAVE,
        alignment=1,
    )
    doc_style = ParagraphStyle(
        "doc_titulo", fontSize=12,
        textColor=COLOR_TEXTO,
        alignment=1, spaceBefore=6, spaceAfter=3,
    )

    # Datos empresa
    razon = config.get("razon_social") or "Droguería"
    partes = []
    if config.get("nit"): partes.append(f"NIT {config['nit']}")
    if config.get("direccion"): partes.append(config["direccion"])
    if config.get("ciudad"): partes.append(config["ciudad"])
    if config.get("telefono"): partes.append(f"Tel. {config['telefono']}")

    # ¿Hay logo?
    logo_ruta = config.get("logo_ruta")
    logo_path = None
    if logo_ruta:
        from .utils_imagenes import ruta_de
        ruta_fisica = ruta_de(logo_ruta)
        if ruta_fisica.exists():
            logo_path = str(ruta_fisica)

    if logo_path:
        # Tabla: logo a la izquierda, datos de empresa al centro
        logo_img = Image(logo_path, width=2.2 * cm, height=2.2 * cm, kind="proportional")
        logo_img.hAlign = "LEFT"

        texto_empresa = [
            Paragraph(razon, titulo_style),
        ]
        if partes:
            texto_empresa.append(Paragraph(" · ".join(partes), sub_style))

        tabla = Table(
            [[logo_img, texto_empresa]],
            colWidths=[3 * cm, None],
        )
        tabla.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
            ("LEFTPADDING", (0, 0), (-1, -1), 0),
            ("RIGHTPADDING", (0, 0), (-1, -1), 0),
            ("TOPPADDING", (0, 0), (-1, -1), 0),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
        ]))
        elementos.append(tabla)
    else:
        # Sin logo: solo texto centrado (comportamiento anterior)
        elementos.append(Paragraph(razon, titulo_style))
        if partes:
            elementos.append(Paragraph(" · ".join(partes), sub_style))

    # Línea de color y título del documento
    from reportlab.platypus import HRFlowable
    elementos.append(HRFlowable(width="100%", thickness=1.2, color=COLOR_MARCA, spaceBefore=4, spaceAfter=2))
    elementos.append(Paragraph(f"<b>{titulo_pdf}</b>", doc_style))
    if subtitulo_extra:
        elementos.append(Paragraph(subtitulo_extra, sub_style))

    return elementos


# =====================================================================
# VERSIÓN 1.1.27 · MEMBRETE EN TODAS LAS HOJAS Y «PÁGINA N DE M»
# ---------------------------------------------------------------------
# Pedido de Fernando: el PDF del semáforo de vencimientos quedaba pegado al
# borde y el logo y los datos del negocio solo salían en la primera hoja.
# Ahora todos los PDF se arman con construir_pdf(doc, elementos), que:
#   1. Deja márgenes cómodos (mínimo 1,5 cm a los lados y 2 cm abajo).
#   2. Pinta el MEMBRETE arriba de CADA hoja: logo, nombre, NIT, dirección,
#      ciudad, teléfono y una raya de color. (Por eso el margen de arriba es
#      más grande: el texto empieza debajo del membrete.)
#   3. Pinta el pie de siempre (negocio, quién imprimió y cuándo) y el
#      número de hoja como «Página 2 de 5».
# Las tablas que pasan de una hoja a otra repiten sus títulos con
# repeatRows=1 (eso va en cada tabla), y una fila nunca se parte en dos hojas
# (así trabaja reportlab).
# =====================================================================
ALTO_MEMBRETE = 2.1 * cm      # alto del bloque del membrete (logo de 1,7 cm + aire)
ARRIBA_MEMBRETE = 0.9 * cm    # distancia del borde de arriba de la hoja al membrete
# En las hojas ACOSTADAS (actas de recepción, listados anchos) cabe menos de alto: el
# membrete se hace más bajito para que sigan cabiendo 20 productos o más por hoja.
ALTO_MEMBRETE_ACOSTADA = 1.55 * cm
ARRIBA_MEMBRETE_ACOSTADA = 0.6 * cm


def _medidas_membrete(doc):
    """(distancia desde arriba, alto, lado del logo) según si la hoja está parada o acostada."""
    ancho, alto = doc.pagesize
    if ancho > alto:
        return ARRIBA_MEMBRETE_ACOSTADA, ALTO_MEMBRETE_ACOSTADA, 1.3 * cm
    return ARRIBA_MEMBRETE, ALTO_MEMBRETE, 1.7 * cm


def _datos_membrete():
    """Lee de Configuración lo que va en el membrete: nombre, línea de datos y logo."""
    from .configuracion import obtener_config
    try:
        config = obtener_config()
    except Exception:
        config = {}
    razon = config.get("razon_social") or config.get("nombre_comercial") or "Droguería"
    partes = []
    if config.get("nit"): partes.append(f"NIT {config['nit']}")
    if config.get("direccion"): partes.append(config["direccion"])
    if config.get("ciudad"): partes.append(config["ciudad"])
    if config.get("telefono"): partes.append(f"Tel. {config['telefono']}")
    logo_path = None
    if config.get("logo_ruta"):
        try:
            from .utils_imagenes import ruta_de
            ruta_fisica = ruta_de(config["logo_ruta"])
            if ruta_fisica.exists():
                logo_path = str(ruta_fisica)
        except Exception:
            logo_path = None
    return razon, " · ".join(partes), logo_path


def _texto_que_quepa(canvas, texto, fuente, tamano, ancho_max, minimo=6):
    """Achica la letra hasta que el texto quepa en ancho_max (para direcciones largas)."""
    while tamano > minimo and canvas.stringWidth(texto, fuente, tamano) > ancho_max:
        tamano -= 0.5
    return tamano


def membrete(canvas, doc):
    """Dibuja el membrete arriba de la hoja (se llama en CADA hoja)."""
    razon, linea_datos, logo_path = getattr(doc, "_membrete", None) or _datos_membrete()
    ancho, alto = doc.pagesize
    izquierda, derecha = doc.leftMargin, ancho - doc.rightMargin
    distancia, alto_membrete, lado = _medidas_membrete(doc)
    arriba = alto - distancia                        # borde de arriba del membrete
    abajo = arriba - alto_membrete                   # donde va la raya de color
    chico = alto_membrete < ALTO_MEMBRETE            # hoja acostada: todo un poco más bajito
    canvas.saveState()
    # Logo a la izquierda (si hay), sin deformarlo
    texto_izq, texto_der = izquierda, derecha
    if logo_path:
        try:
            canvas.drawImage(logo_path, izquierda, abajo + 0.15 * cm, width=lado, height=lado,
                             preserveAspectRatio=True, anchor="sw", mask="auto")
            # El texto se centra en el espacio que queda, dejando el mismo aire a la derecha
            texto_izq, texto_der = izquierda + lado + 0.3 * cm, derecha - lado - 0.3 * cm
        except Exception:
            pass                                     # logo dañado: el membrete sale sin logo
    centro = (texto_izq + texto_der) / 2
    ancho_texto = texto_der - texto_izq
    # Nombre del negocio (grande, color de la marca)
    tam = _texto_que_quepa(canvas, razon, "Helvetica-Bold", 12 if chico else 13, ancho_texto)
    canvas.setFont("Helvetica-Bold", tam)
    canvas.setFillColor(COLOR_MARCA)
    canvas.drawCentredString(centro, abajo + (0.8 if chico else 1.15) * cm, razon)
    # NIT · dirección · ciudad · teléfono (gris, más pequeño)
    if linea_datos:
        tam = _texto_que_quepa(canvas, linea_datos, "Helvetica", 8.5, ancho_texto)
        canvas.setFont("Helvetica", tam)
        canvas.setFillColor(COLOR_SUAVE)
        canvas.drawCentredString(centro, abajo + (0.35 if chico else 0.6) * cm, linea_datos)
    # Raya de color debajo del membrete
    canvas.setStrokeColor(COLOR_MARCA)
    canvas.setLineWidth(1.2)
    canvas.line(izquierda, abajo, derecha, abajo)
    canvas.restoreState()


def _hoja(canvas, doc):
    """Lo que lleva cada hoja: membrete arriba y pie abajo."""
    membrete(canvas, doc)
    pie_de_pagina(canvas, doc)


try:
    from reportlab.pdfgen.canvas import Canvas as _CanvasBase
except Exception:                                    # pragma: no cover
    _CanvasBase = object


class CanvasNumerado(_CanvasBase):
    """Lienzo que escribe «Página N de M» en cada hoja.

    El problema: mientras se dibuja la hoja 1 todavía no se sabe cuántas hojas habrá.
    La solución (la receta de reportlab): guardar cada hoja en vez de escribirla y,
    al final (save), ya con el total, escribir el número en cada una.
    """
    numera_paginas = True                           # pie_de_pagina() ve esto y no pone su número

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._hojas_guardadas = []

    def showPage(self):
        self._hojas_guardadas.append(dict(self.__dict__))   # se guarda la hoja terminada
        self._startPage()

    def save(self):
        total = len(self._hojas_guardadas)
        for estado in self._hojas_guardadas:
            self.__dict__.update(estado)
            self._numero_de_pagina(total)
            super().showPage()
        super().save()

    def _numero_de_pagina(self, total):
        ancho, _alto = self._pagesize
        margen = getattr(self, "_margen_derecho", 1.5 * cm)
        y = getattr(self, "_y_pie", 1.15 * cm)
        self.saveState()
        self.setFont("Helvetica", 7)
        self.setFillColor(COLOR_SUAVE)
        self.drawRightString(ancho - margen, y, f"Página {self._pageNumber} de {total}")
        self.restoreState()


def construir_pdf(doc, elementos):
    """Arma el PDF con membrete en todas las hojas, márgenes cómodos y «Página N de M».

    Uso (en vez de doc.build(...)):
        doc = SimpleDocTemplate(buffer, pagesize=A4, ...)
        elementos = list(encabezado_pdf(config, "TÍTULO"))
        ...
        construir_pdf(doc, elementos)
    """
    # Márgenes mínimos para que nada quede pegado al borde
    doc.leftMargin = max(doc.leftMargin, 1.5 * cm)
    doc.rightMargin = max(doc.rightMargin, 1.5 * cm)
    doc.bottomMargin = max(doc.bottomMargin, 1.6 * cm)
    # Arriba: el espacio del membrete + un poco de aire antes de que empiece el texto
    distancia, alto_membrete, _lado = _medidas_membrete(doc)
    doc.topMargin = distancia + alto_membrete + 0.35 * cm
    doc._membrete = _datos_membrete()               # se lee una sola vez, no en cada hoja
    margen_derecho, y_pie = doc.rightMargin, doc.bottomMargin - 0.35 * cm

    def lienzo(*args, **kwargs):
        c = CanvasNumerado(*args, **kwargs)
        c._margen_derecho, c._y_pie = margen_derecho, y_pie   # dónde va «Página N de M»
        return c

    doc.build(elementos, onFirstPage=_hoja, onLaterPages=_hoja, canvasmaker=lienzo)
