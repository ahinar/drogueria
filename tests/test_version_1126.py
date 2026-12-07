"""
PRUEBAS DE LA VERSIÓN 1.1.26 (lo que encontró Fernando con la factura de Surtilider)
  En «Llega en» solo salía «Unidad» y la cantidad no se podía cambiar, aunque la factura
  dijera «HERBAL ESSEN ACOND ARGAN 18ML X12U» (1 display de 12 sobres).
  Ahora: «Otra caja…» (¿cuántas trae?), ya escogida con 12 si la descripción lo dice y la
  ficha no tiene esa caja; la cantidad se puede editar; y lo escogido queda RECORDADO.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_reportes import BaseReportes
from test_version_1124 import TestImportar, factura, linea

HERBAL = linea(1, "HERBAL ESSEN ACOND ARGAN 18ML X12U", "1.00", "9053.66", iva="19.00", barras="7500435000001")


class TestTrae(BaseReportes):
    def test_cuantas_trae(self):
        from app.factura_ficha import trae_de
        for texto, n in (("HERBAL ESSEN ACOND ARGAN 18ML X12U", 12), ("H&S LIMP. RENO 18MLX12SOB", 12),
                         ("Pregabalina 75mg Caja x30 cápsulas", 30), ("Sulfadiazina Tubo X15 G", 1),
                         ("Tramadol 100Mg Gotas Fr X 10Ml", 1), ("CEP PRO COMPACT X6U", 6)):
            self.assertEqual(trae_de(texto), n, texto)


class TestOtraCaja(BaseReportes):
    subir = TestImportar.subir
    json_de = TestImportar.json_de

    def setUp(self):
        super().setUp()
        con = self.db()
        con.execute("UPDATE productos SET codigo_barras = '7500435000001' WHERE id = 1")
        self.prov = con.execute("INSERT INTO proveedores (nit, razon_social, activo, creado_en) "
                                "VALUES ('800201315-1', 'SURTILIDER', 1, '2026-01-01')").lastrowid
        con.commit()
        con.close()

    def pasar(self, **extra):
        fj = self.json_de(self.subir(factura([HERBAL], nit="800201315")).get_data(as_text=True))
        datos = {"factura_json": fj, "proveedor_id": str(self.prov), "producto_1": "1"}
        datos.update(extra)
        return self.post(self.c, "/recepciones/importar/pasar", datos, follow_redirects=True)

    def test_viene_escogida_otra_caja_x12(self):
        html = self.subir(factura([HERBAL], nit="800201315")).get_data(as_text=True)
        self.assertIn('<option value="otra" selected>', html)
        self.assertIn('name="factor_otro_1"', html)
        self.assertIn('value="12"', html)
        self.assertIn("según la factura: x12", html)
        self.assertIn('name="cantidad_1"', html)                       # la cantidad se puede cambiar

    def test_pasar_con_otra_caja_y_otra_cantidad(self):
        self.pasar(presentacion_1="otra", factor_otro_1="12", cantidad_1="2")
        datos = json.loads(self.uno("SELECT datos FROM recepciones_espera")["datos"])
        # «Otra caja x 12» pasa como la unidad de medida «Caja x 12» (creada si no existía)
        u = self.uno("SELECT * FROM unidades_medida WHERE nombre = 'Caja x 12'")
        self.assertEqual(u["cantidad"], 12)
        self.assertEqual((datos["linea_presentacion"], datos["linea_cantidad_recibida"]), ([f"u{u['id']}"], ["2"]))
        self.assertEqual(self.uno("SELECT factor_otro FROM proveedor_productos")["factor_otro"], 12)
        # La recepción abierta la muestra así: 2 Caja x 12 = 24 sobres
        html = self.c.get("/recepciones/nueva?espera=" + str(self.uno("SELECT id FROM recepciones_espera")["id"])).get_data(as_text=True)
        self.assertIn(f'data-actual="u{u["id"]}"', html)
        # Y al confirmar entran 24 unidades
        with self.app.test_request_context():
            from app.recepciones import _presentacion_por_unidad
            self.assertEqual(_presentacion_por_unidad(1, u["id"])["factor"], 12)
        # La próxima vez: recordado, con «Otra caja x 12»
        html = self.subir(factura([HERBAL], numero="FV2", nit="800201315")).get_data(as_text=True)
        self.assertIn("recordado", html)
        self.assertIn('<option value="otra" selected>', html)

    def test_otra_sin_cuantas_trae(self):
        r = self.pasar(presentacion_1="otra", factor_otro_1="")
        self.assertIn("cuántas trae la caja", r.get_data(as_text=True))
        self.assertIsNone(self.uno("SELECT * FROM recepciones_espera"))

    def test_por_unidad_sigue_funcionando(self):
        self.pasar(presentacion_1="0", cantidad_1="1")
        datos = json.loads(self.uno("SELECT datos FROM recepciones_espera")["datos"])
        self.assertEqual((datos["linea_presentacion"], datos["linea_factor_otro"]), (["0"], [""]))
