"""
PRUEBAS DE LA VERSIÓN 1.1.22
============================
Lo que encontró Fernando: creó «Caja Social» en Configuración → Formas de pago y ocultó
Davivienda, pero al PAGAR UNA FACTURA (Cuentas por pagar, o la recepción de contado)
Caja Social no salía y Davivienda sí. La lista de «de dónde salió la plata» se armaba
una sola vez al prender el programa (app/cuentas_pagar.py, antes ORIGENES).
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_version_117 import Base117, HOY


class TestPagarConCuentaNueva(Base117):
    def setUp(self):
        super().setUp()
        # Lo mismo que hizo Fernando en Configuración → Formas de pago
        self.post(self.c, "/configuracion/formas-pago/agregar", {"nombre": "Caja Social", "icono": "🔵"})
        self.post(self.c, "/configuracion/formas-pago/davivienda/mostrar", {"ocultar": "1"})
        self.clave = self.uno("SELECT clave FROM cuentas_bancarias WHERE nombre = 'Caja Social'")["clave"]

    def test_sale_al_pagar_una_factura(self):
        _, rec = self.recibir()
        html = self.c.get(f"/cuentas-por-pagar/pagar/{rec['id']}").get_data(as_text=True)
        self.assertIn("Caja Social", html)
        self.assertIn(f'value="{self.clave}"', html)
        self.assertNotIn('value="davivienda"', html)                 # la oculta ya no se ofrece

    def test_pagar_desde_caja_social(self):
        _, rec = self.recibir()
        r = self.post(self.c, f"/cuentas-por-pagar/pagar/{rec['id']}",
                      {"monto": "40000", "fecha": HOY, "origen": self.clave}, follow_redirects=True)
        self.assertIn("desde Caja Social", r.get_data(as_text=True))
        self.assertEqual(self.uno("SELECT pago_estado FROM recepciones WHERE id = ?", rec["id"])["pago_estado"], "pagada")
        self.assertEqual(self.saldo(self.clave), -40000)                # baja el saldo en Bancos
        html = self.c.get("/cuentas-por-pagar/?ver=pagadas").get_data(as_text=True)
        self.assertIn("Caja Social", html)

    def test_la_oculta_no_deja_pagar_pero_lo_viejo_se_ve(self):
        _, rec = self.recibir()
        r = self.post(self.c, f"/cuentas-por-pagar/pagar/{rec['id']}",
                      {"monto": "40000", "fecha": HOY, "origen": "davivienda"}, follow_redirects=True)
        self.assertIn("Escoge de dónde salió la plata", r.get_data(as_text=True))

    def test_recepcion_de_contado(self):
        html = self.c.get("/recepciones/nueva").get_data(as_text=True)
        self.assertIn(f'value="{self.clave}"', html)
        _, rec = self.recibir(pago_modo="contado", pago_origen=self.clave, factura="F-CS")
        self.assertIsNotNone(rec)
        self.assertEqual(self.uno("SELECT origen FROM pagos_proveedores")["origen"], self.clave)
        self.assertIn("Caja Social", self.c.get(f"/recepciones/{rec['id']}").get_data(as_text=True))
