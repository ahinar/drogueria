"""
PRUEBAS DE LA VERSIÓN 1.1.24: cargar la factura electrónica (XML) en la recepción.
  - TestLeerFactura: app/factura_xml.py lee el «sobre» de la DIAN (AttachedDocument) con la
    factura adentro, o la factura sola, o el .zip; saca lote/vencimiento/registro de la nota
    de la línea y quita los datos de relleno («Lote: 0», vencimiento 2050).
  - TestImportar: las pantallas (app/recepciones_xml.py): emparejar por código de barras,
    escoger a mano, RECORDAR lo escogido, crear el proveedor y pasar a una recepción abierta.

Las facturas de aquí son INVENTADAS, con la misma forma de las reales (FJM y Surtilider).
"""
import io
import json
import sys
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_reportes import BaseReportes


def linea(n, desc, cant, valor, iva=None, barras="", cod_prov="", nota=""):
    """Una <cac:InvoiceLine> como las de los proveedores."""
    impuesto = (f"<cac:TaxTotal><cac:TaxSubtotal><cac:TaxCategory><cbc:Percent>{iva}</cbc:Percent>"
                "</cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>") if iva is not None else ""
    props = (f"<cac:AdditionalItemProperty><cbc:Name>Código de barras</cbc:Name><cbc:Value>{barras}</cbc:Value>"
             "</cac:AdditionalItemProperty>") if barras else ""
    prov = f"<cac:SellersItemIdentification><cbc:ID>{cod_prov}</cbc:ID></cac:SellersItemIdentification>" if cod_prov else ""
    return (f"<cac:InvoiceLine><cbc:ID>{n}</cbc:ID>" + (f"<cbc:Note>{escape(nota)}</cbc:Note>" if nota else "") +
            f"<cbc:InvoicedQuantity unitCode=\"94\">{cant}</cbc:InvoicedQuantity>"
            f"<cbc:LineExtensionAmount currencyID=\"COP\">{valor}</cbc:LineExtensionAmount>{impuesto}"
            f"<cac:Item><cbc:Description>{escape(desc)}</cbc:Description>{prov}{props}</cac:Item>"
            f"<cac:Price><cbc:PriceAmount currencyID=\"COP\">{valor}</cbc:PriceAmount></cac:Price></cac:InvoiceLine>")


def factura(lineas, numero="FV100", nit="901515179", nombre="FJM INVERSIONES SAS", sobre=True):
    inv = ('<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" '
           'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" '
           'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">'
           f"<cbc:ID>{numero}</cbc:ID><cbc:UUID>cufe123</cbc:UUID><cbc:IssueDate>2026-12-05</cbc:IssueDate>"
           "<cbc:Note>Valor a pagar (hasta el 04/01/2027): $1.000. Descuento por pronto pago: $50.</cbc:Note>"
           "<cac:AccountingSupplierParty><cac:Party><cac:PartyTaxScheme>"
           f"<cbc:RegistrationName>{nombre}</cbc:RegistrationName><cbc:CompanyID>{nit}</cbc:CompanyID>"
           "</cac:PartyTaxScheme></cac:Party></cac:AccountingSupplierParty>"
           "<cac:PaymentMeans><cbc:ID>2</cbc:ID><cbc:PaymentDueDate>2027-01-04</cbc:PaymentDueDate></cac:PaymentMeans>"
           "<cac:LegalMonetaryTotal><cbc:PayableAmount>1000</cbc:PayableAmount></cac:LegalMonetaryTotal>"
           + "".join(lineas) + "</Invoice>")
    if not sobre:
        return inv.encode("utf-8")
    return ('<AttachedDocument xmlns="urn:oasis:names:specification:ubl:schema:xsd:AttachedDocument-2" '
            'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" '
            'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">'
            "<cac:Attachment><cac:ExternalReference><cbc:Description><![CDATA["
            '<?xml version="1.0" encoding="UTF-8"?>' + inv +
            "]]></cbc:Description></cac:ExternalReference></cac:Attachment></AttachedDocument>").encode("utf-8")


DOS_LINEAS = [
    linea(1, "Pregabalina 75mg Caja x30", "3.00", "56409", barras="7702184011621",
          nota="Lote: G010126 | Registro sanitario: INVIMA 2017M-0017645 | Fecha de Vencimiento: 2028-01-30"),
    linea(2, "JABON B/P SUR 110GR", "2.00", "21396.82", iva="19.00", cod_prov="151680",
          nota="Lote: 0 | Fecha de Vencimiento: 2050-06-01"),
]


class TestLeerFactura(BaseReportes):
    def leer(self, contenido, nombre="f.xml"):
        from app import factura_xml
        return factura_xml.leer(contenido, nombre)

    def test_sobre_de_la_dian(self):
        d = self.leer(factura(DOS_LINEAS))
        self.assertEqual((d["numero"], d["proveedor_nit"], d["vence_pago"]), ("FV100", "901515179", "2027-01-04"))
        a, b = d["lineas"]
        self.assertEqual((a["cantidad"], a["costo"], a["iva"]), (3, 18803, 0))
        self.assertEqual((a["lote"], a["vence"], a["registro"]), ("G010126", "2028-01-30", "INVIMA 2017M-0017645"))
        self.assertEqual(a["codigo_barras"], "7702184011621")
        self.assertEqual((b["codigo_proveedor"], b["iva"], b["costo"]), ("151680", 19, 10698.41))
        self.assertEqual((b["lote"], b["vence"], b["relleno"]), ("", "", True))      # datos de relleno
        self.assertIn("pronto pago", d["notas"][0])

    def test_factura_sola_y_zip(self):
        self.assertEqual(len(self.leer(factura(DOS_LINEAS, sobre=False))["lineas"]), 2)
        z = io.BytesIO()
        with zipfile.ZipFile(z, "w") as zf:
            zf.writestr("factura.pdf", b"%PDF")
            zf.writestr("ad0901.xml", factura(DOS_LINEAS))
        self.assertEqual(self.leer(z.getvalue(), "f.zip")["numero"], "FV100")

    def test_archivos_malos(self):
        from app.factura_xml import FacturaInvalida
        with self.assertRaises(FacturaInvalida):
            self.leer(b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><Invoice/>')
        with self.assertRaises(FacturaInvalida):
            self.leer(b"esto no es xml")
        with self.assertRaisesRegex(FacturaInvalida, "NOTA"):
            self.leer(b'<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"/>')


class TestImportar(BaseReportes):
    def setUp(self):
        super().setUp()
        con = self.db()
        con.execute("UPDATE productos SET codigo_barras = '7702184011621' WHERE id = 1")
        self.prov = con.execute("INSERT INTO proveedores (nit, razon_social, activo, creado_en) "
                                "VALUES ('901515179-1', 'FJM', 1, '2026-01-01')").lastrowid
        con.commit()
        con.close()

    def subir(self, contenido=None):
        datos = {"archivo": (io.BytesIO(contenido or factura(DOS_LINEAS)), "factura.xml")}
        return self.post(self.c, "/recepciones/importar", datos, content_type="multipart/form-data")

    def json_de(self, html):
        import html as h
        import re
        return h.unescape(re.search(r'name="factura_json" value="([^"]*)"', html).group(1))

    def test_pantallas(self):
        self.assertIn("Leer factura", self.c.get("/recepciones/importar").get_data(as_text=True))
        self.assertIn("Cargar factura electrónica", self.c.get("/recepciones/").get_data(as_text=True))
        html = self.subir().get_data(as_text=True)
        self.assertIn("por código de barras", html)                    # la pregabalina sola
        self.assertIn("1 por escoger", html)                            # el jabón (código del proveedor)
        self.assertIn(f'value="{self.prov}" selected', html)            # proveedor por NIT (con o sin DV)
        self.assertIn("pronto pago", html)

    def test_pasar_y_recordar(self):
        fj = self.json_de(self.subir().get_data(as_text=True))
        base = {"factura_json": fj, "proveedor_id": str(self.prov), "producto_1": "1", "presentacion_1": "0"}
        # Sin escoger el jabón: no deja
        r = self.post(self.c, "/recepciones/importar/pasar", base, follow_redirects=True)
        self.assertIn("Falta escoger", r.get_data(as_text=True))
        # Escogiendo el producto 2 para el jabón
        r = self.post(self.c, "/recepciones/importar/pasar", {**base, "producto_2": "2", "presentacion_2": "0"})
        self.assertIn("/recepciones/nueva?espera=", r.headers["Location"])
        esp = self.uno("SELECT * FROM recepciones_espera")
        datos = json.loads(esp["datos"])
        self.assertEqual(datos["linea_producto_id"], ["1", "2"])
        self.assertEqual(datos["linea_lote"], ["G010126", ""])
        self.assertEqual(datos["linea_costo"], ["18803", "10698.4"])
        self.assertEqual(datos["linea_iva"], ["0", "19"])
        self.assertEqual(datos["factura_numero"], ["FV100"])
        self.assertEqual(datos["pago_vence"], ["2027-01-04"])
        self.assertEqual(esp["total_lineas"], 2)
        # La pantalla de la recepción la abre con todo
        html = self.c.get(r.headers["Location"]).get_data(as_text=True)
        self.assertIn('value="G010126"', html)
        # Quedó RECORDADO: la próxima factura del mismo proveedor ya trae el jabón
        self.assertEqual(self.uno("SELECT producto_id FROM proveedor_productos WHERE codigo = '151680'")["producto_id"], 2)
        html = self.subir(factura(DOS_LINEAS, numero="FV101")).get_data(as_text=True)
        self.assertIn("recordado", html)
        self.assertNotIn("por escoger", html)
        # Y la misma factura otra vez: avisa que quedaría doble
        self.assertIn("ya se cargó antes", self.subir().get_data(as_text=True))

    def test_omitir_y_proveedor_nuevo(self):
        fj = self.json_de(self.subir(factura(DOS_LINEAS, nit="800201315", nombre="SURTILIDER SAS")).get_data(as_text=True))
        r = self.post(self.c, "/recepciones/importar/pasar",
                      {"factura_json": fj, "proveedor_id": "nuevo", "producto_1": "1", "omitir_2": "1"})
        self.assertEqual(r.status_code, 302)
        p = self.uno("SELECT * FROM proveedores WHERE nit = '800201315'")
        self.assertEqual(p["razon_social"], "SURTILIDER SAS")
        self.assertEqual(self.uno("SELECT total_lineas n FROM recepciones_espera")["n"], 1)

    def test_archivo_malo(self):
        r = self.subir(b"no es una factura")
        self.assertEqual(r.status_code, 302)
        r = self.c.get(r.headers["Location"])
        self.assertIn("No se pudo leer la factura", r.get_data(as_text=True))
