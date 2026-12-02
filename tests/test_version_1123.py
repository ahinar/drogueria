"""
PRUEBAS DE LA VERSIÓN 1.1.23 (pedidos de Fernando del 1 de diciembre)
=====================================================================
  1. TestGastoDeCaja: en Gastos → Nuevo gasto, si es en efectivo, «¿De dónde salió la
     plata?» (caja menor / caja del POS abierta / ninguna), y que la caja se arregle sola
     al editar o anular el gasto (app/gastos_caja.py).
  2. TestMixtoRepartido: Reportes → Ventas → «Por forma de pago» reparte cada venta con
     pago mixto en sus formas (informes._por_forma_de_pago).
"""
import json
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_fase2_ventas import FUTURO
from test_reportes import BaseReportes

HOY = date.today().isoformat()


# =====================================================================
# 1. GASTOS EN EFECTIVO: ¿DE DÓNDE SALIÓ LA PLATA?
# =====================================================================
class TestGastoDeCaja(BaseReportes):
    def setUp(self):
        super().setUp()
        self.cat = self.uno("SELECT id FROM catalogos WHERE tipo = 'categoria_gasto' LIMIT 1")["id"]
        # La caja menor arranca con $100.000
        self.post(self.c, "/caja-menor/aporte", {"monto": "100000", "motivo": "Fondo"})

    def saldo_cm(self):
        with self.app.test_request_context():
            from app.caja_menor import saldo_actual
            return saldo_actual()

    def gasto(self, monto="30000", origen="caja_menor", forma="efectivo", url="/contabilidad/gastos/nuevo"):
        return self.post(self.c, url, {"fecha": HOY, "categoria_id": str(self.cat), "descripcion": "Arreglo puerta",
                                       "monto": monto, "forma_pago": forma, "origen": origen},
                         follow_redirects=True)

    def ultimo(self):
        return self.uno("SELECT * FROM gastos ORDER BY id DESC LIMIT 1")

    def test_formulario_pregunta(self):
        html = self.c.get("/contabilidad/gastos/nuevo").get_data(as_text=True)
        self.assertIn("¿De dónde salió la plata?", html)
        self.assertIn('value="caja_menor" checked', html)
        self.assertIn("no hay caja abierta", html)                     # sin caja del POS abierta

    def test_caja_menor_baja_y_anular_devuelve(self):
        r = self.gasto()
        self.assertIn("Se descontó de la caja menor", r.get_data(as_text=True))
        self.assertEqual(self.saldo_cm(), 70000)
        g = self.ultimo()
        self.assertEqual(g["origen"], "caja_menor")
        # Editar el monto: la caja menor se ajusta
        self.gasto(monto="25000", url=f"/contabilidad/gastos/{g['id']}/editar")
        self.assertEqual(self.saldo_cm(), 75000)
        # Anular: la plata vuelve; el renglón sigue en la caja menor marcado
        self.post(self.c, f"/contabilidad/gastos/{g['id']}/anular", {})
        self.assertEqual(self.saldo_cm(), 100000)
        self.assertIn("gasto anulado · no cuenta", self.c.get("/caja-menor/").get_data(as_text=True))
        # Reactivar: vuelve a salir
        self.post(self.c, f"/contabilidad/gastos/{g['id']}/anular", {})
        self.assertEqual(self.saldo_cm(), 75000)
        # La lista dice de dónde salió
        self.assertIn("Caja menor", self.c.get("/contabilidad/gastos/").get_data(as_text=True))

    def test_ninguna_no_toca(self):
        self.gasto(origen="ninguna")
        self.assertEqual(self.saldo_cm(), 100000)

    def test_otra_forma_de_pago_no_toca_cajas(self):
        self.gasto(forma="nequi", origen="caja_menor")
        self.assertEqual(self.saldo_cm(), 100000)
        self.assertEqual(self.ultimo()["origen"], "ninguna")

    def test_cambiar_de_caja_menor_a_ninguna(self):
        self.gasto()
        g = self.ultimo()
        self.gasto(origen="ninguna", url=f"/contabilidad/gastos/{g['id']}/editar")
        self.assertEqual(self.saldo_cm(), 100000)

    def test_caja_del_pos(self):
        self.abrir_caja()
        caja = self.uno("SELECT * FROM cajas WHERE estado = 'abierta'")
        self.gasto(origen="pos")
        g = self.ultimo()
        self.assertEqual(g["caja_id"], caja["id"])
        mov = self.uno(f"SELECT * FROM caja_movimientos WHERE gasto_id = {g['id']}")
        self.assertEqual((mov["tipo"], mov["monto"]), ("salida", 30000))
        # Anular con la caja abierta: se quita la salida
        self.post(self.c, f"/contabilidad/gastos/{g['id']}/anular", {})
        self.assertIsNone(self.uno(f"SELECT * FROM caja_movimientos WHERE gasto_id = {g['id']}"))

    def test_caja_del_pos_cerrada_no_se_cambia(self):
        self.abrir_caja()
        self.gasto(origen="pos")
        g = self.ultimo()
        self.post(self.c, "/pos/api/cerrar-caja", {"efectivo_contado": "0"})
        r = self.gasto(monto="99999", origen="pos", url=f"/contabilidad/gastos/{g['id']}/editar")
        self.assertIn("ya se cerró", r.get_data(as_text=True))
        self.assertEqual(self.ultimo()["monto"], 30000)
        r = self.post(self.c, f"/contabilidad/gastos/{g['id']}/anular", {}, follow_redirects=True)
        self.assertIn("ya se cerró", r.get_data(as_text=True))
        self.assertIsNotNone(self.uno(f"SELECT * FROM caja_movimientos WHERE gasto_id = {g['id']}"))

    def test_pos_sin_caja_abierta(self):
        r = self.gasto(origen="pos")
        self.assertIn("No hay caja del POS abierta", r.get_data(as_text=True))
        self.assertIsNone(self.uno("SELECT * FROM gastos"))

    def test_gasto_del_pos_desde_caja_menor_y_anulado(self):
        """El 💸 del POS también: si se anula en Gastos, vuelve a la caja menor."""
        self.lote(1, "L1", FUTURO, 10)
        self.abrir_caja()
        antes = self.saldo_cm()
        j = self.post(self.c, "/pos/api/gasto", {"categoria_id": str(self.cat), "descripcion": "Bolsas",
                                                 "monto": "5000", "forma_pago": "efectivo",
                                                 "origen": "caja_menor"}).get_json()
        self.assertEqual(self.saldo_cm(), antes - 5000)
        self.post(self.c, f"/contabilidad/gastos/{j['gasto_id']}/anular", {})
        self.assertEqual(self.saldo_cm(), antes)

    def test_gasto_viejo_no_se_descuenta_al_editar(self):
        con = self.db()
        con.execute("INSERT INTO gastos (fecha, categoria_id, descripcion, monto, forma_pago, activo, creado_en) "
                    "VALUES (?, ?, 'Viejo', 10000, 'efectivo', 1, ?)", (HOY + " 08:00:00", self.cat, HOY))
        con.commit()
        con.close()
        g = self.ultimo()
        html = self.c.get(f"/contabilidad/gastos/{g['id']}/editar").get_data(as_text=True)
        self.assertIn('value="ninguna" checked', html)


# =====================================================================
# 2. PAGO MIXTO REPARTIDO EN EL REPORTE DE VENTAS
# =====================================================================
class TestMixtoRepartido(BaseReportes):
    def test_reparte(self):
        self.lote(1, "L1", FUTURO, 50)
        self.abrir_caja()
        cobrar = lambda datos: self.post(self.c, "/pos/api/cobrar", datos).get_json()
        # $2.000 mixto: $1.500 Nequi + $500 efectivo
        j = cobrar({"carrito": json.dumps([{"producto_id": 1, "cantidad": 2}]), "forma_pago": "mixto",
                    "pagos": json.dumps({"nequi": 1500}), "monto_recibido": "500"})
        self.assertTrue(j["ok"], j)
        # $3.000 en efectivo y $1.000 por Nequi, normales
        cobrar({"carrito": json.dumps([{"producto_id": 1, "cantidad": 3}]), "forma_pago": "efectivo",
                "monto_recibido": "3000"})
        cobrar({"carrito": json.dumps([{"producto_id": 1, "cantidad": 1}]), "forma_pago": "nequi"})
        from app import informes
        with self.app.test_request_context():
            from flask import g
            g.user = {"rol": "administrador"}
            hoy = date.today()
            d = informes.ventas(hoy, hoy, hoy, hoy)
        formas = {f["nombre"]: f for f in d["por_pago"]}
        self.assertNotIn("Mixto", formas)
        self.assertAlmostEqual(formas["Efectivo"]["total"], 3500)
        self.assertAlmostEqual(formas["Efectivo"]["mixto"], 500)
        self.assertAlmostEqual(formas["Nequi"]["total"], 2500)
        self.assertEqual(formas["Nequi"]["n"], 2)
        self.assertAlmostEqual(sum(f["total"] for f in d["por_pago"]), 6000)     # cuadra con el total
        html = self.c.get("/reportes/ventas").get_data(as_text=True)
        self.assertIn("de pagos mixtos", html)
