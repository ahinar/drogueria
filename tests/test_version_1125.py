"""
PRUEBAS DE LA VERSIÓN 1.1.25 (cargar factura electrónica, mejoras pedidas por Fernando)
  - TestSugerir: los productos más parecidos (app/factura_ficha.sugerir), sin confundir 75 mg con 150 mg.
  - TestAdivinar: la ficha que se arma de la descripción («Pregabalina 75mg Caja x30 cápsulas ECAR»).
  - TestCrearDesdeFactura: «➕ Crear este producto» (recepciones.importar_crear_producto).
  - TestAprenderBarras: al pasar a la recepción, el código de barras de la factura queda en el producto.
"""
import io
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_reportes import BaseReportes
from test_version_1124 import TestImportar, factura, linea

PREGA = linea(1, "Pregabalina 75mg Caja x30 cápsulas ECAR", "3.00", "56409", barras="7702184011621",
              nota="Lote: G010126 | Registro sanitario: INVIMA 2017M-0017645 | Fecha de Vencimiento: 2028-01-30")


class Base(BaseReportes):
    # Las mismas ayudas de las pruebas de la 1.1.24 (sin heredar sus pruebas)
    subir = TestImportar.subir
    json_de = TestImportar.json_de

    def setUp(self):
        super().setUp()
        con = self.db()
        self.prov = con.execute("INSERT INTO proveedores (nit, razon_social, activo, creado_en) "
                                "VALUES ('901515179-1', 'FJM', 1, '2026-01-01')").lastrowid
        self.lab = con.execute("INSERT INTO catalogos (tipo, nombre, activo, creado_en) "
                               "VALUES ('laboratorio', 'ECAR', 1, '2026-01-01')").lastrowid
        f = con.execute("SELECT id FROM catalogos WHERE tipo = 'forma_farmaceutica' AND nombre = 'Cápsula'").fetchone()
        self.forma = f[0] if f else con.execute("INSERT INTO catalogos (tipo, nombre, activo, creado_en) "
                                                "VALUES ('forma_farmaceutica', 'Cápsula', 1, '2026-01-01')").lastrowid
        u = con.execute("SELECT unidad_venta_id FROM productos WHERE id = 1").fetchone()[0]
        for nombre, conc in (("PREGABALINA 75 MG CAPSULA", "75 mg"), ("PREGABALINA 150 MG CAPSULA", "150 mg")):
            con.execute("INSERT INTO productos (codigo, nombre, concentracion, laboratorio_id, precio_venta, "
                        "unidad_venta_id, activo, creado_en) VALUES (?, ?, ?, ?, 1000, ?, 1, '2026-01-01')",
                        ("T" + conc.replace(" ", ""), nombre, conc, self.lab, u))
        con.commit()
        con.close()
        self.p75 = self.uno("SELECT id FROM productos WHERE nombre = 'PREGABALINA 75 MG CAPSULA'")["id"]


class TestSugerir(Base):
    def test_el_mas_parecido_primero(self):
        from app.factura_ficha import sugerir
        with self.app.app_context():
            from app.db import get_db
            s = sugerir(get_db(), "Pregabalina 75mg Caja x30 cápsulas ECAR")
        self.assertEqual(s[0]["id"], self.p75)
        self.assertNotIn("150", " ".join(x["nombre"] for x in s[:1]))
        self.assertTrue(all("150" not in x["nombre"] or x["puntos"] < s[0]["puntos"] for x in s))

    def test_en_la_pantalla(self):
        html = self.subir(factura([PREGA])).get_data(as_text=True)
        self.assertIn("¿Es alguno de estos?", html)
        self.assertIn("PREGABALINA 75 MG CAPSULA", html)
        self.assertIn("No existe: crear este producto", html)
        self.assertIn('id="modal-crear"', html)


class TestAdivinar(Base):
    def test_ficha(self):
        from app.factura_ficha import adivinar
        with self.app.app_context():
            from app.db import get_db
            f = adivinar(get_db(), {"descripcion": "Pregabalina 75mg Caja x30 cápsulas ECAR", "iva": 0,
                                    "codigo_barras": "770", "registro": "INVIMA 2017M-0017645", "vence": "2028-01-30",
                                    "costo": 18803})
            g = adivinar(get_db(), {"descripcion": "Sulfadiazina De Plata 0.01 Crema Tópica Tubo X15 G", "iva": 19})
        self.assertEqual((f["nombre"], f["concentracion"], f["trae"]), ("PREGABALINA 75MG CÁPSULAS", "75 mg", 30))
        self.assertEqual((f["laboratorio_id"], f["forma_id"], f["presentacion"]), (self.lab, self.forma, "Caja x 30"))
        self.assertTrue(f["maneja_vencimiento"])
        self.assertEqual((g["trae"], g["concentracion"], g["iva"]), (1, "", 19))     # «X15 G» es el peso, no la concentración


class TestCrearDesdeFactura(Base):
    URL = "/recepciones/importar/crear-producto"

    def crear(self, **extra):
        datos = {"nombre": "pregabalina 75mg cápsulas", "concentracion": "75 mg", "forma_id": str(self.forma),
                 "laboratorio_id": str(self.lab), "trae": "30", "presentacion": "Caja x 30", "precio_venta": "32.000",
                 "iva": "0", "codigo_barras": "7702184011621", "registro": "INVIMA 2017M-0017645",
                 "vende_suelto": "1", "maneja_vencimiento": "1", "costo": "18803"}
        datos.update(extra)
        return self.post(self.c, self.URL, datos).get_json()

    def test_crea_con_la_caja(self):
        j = self.crear()
        self.assertTrue(j["ok"], j)
        p = self.uno(f"SELECT * FROM productos WHERE id = {j['producto']['id']}")
        self.assertEqual((p["nombre"], p["iva_tipo"], p["forma_farmaceutica_id"], p["maneja_vencimiento"]),
                         ("PREGABALINA 75MG CÁPSULAS", "excluido", self.forma, 1))
        self.assertAlmostEqual(p["precio_venta"], 32000 / 30, 1)       # la cápsula suelta
        self.assertIsNone(p["codigo_barras"])                           # el código es de la CAJA...
        caja = self.uno(f"SELECT * FROM producto_presentaciones WHERE id = {j['presentacion_id']}")
        self.assertEqual((caja["factor"], caja["codigo_barras"], caja["precio_venta"]), (30, "7702184011621", 32000))
        # Ahora la misma factura lo empareja SOLO, en la caja
        html = self.subir(factura([PREGA], numero="FV200")).get_data(as_text=True)
        self.assertIn("por código de barras", html)

    def test_validaciones(self):
        self.assertIn("precio", self.crear(precio_venta="")["error"])
        self.assertTrue(self.crear()["ok"])
        self.assertFalse(self.crear(codigo_barras="")["ok"])                    # duplicado (mismo nombre, lab, conc.)
        self.assertIn("ya lo tiene", self.crear(nombre="otro", codigo_barras="7702184011621")["error"])

    def test_por_unidad(self):
        j = self.crear(trae="1", nombre="crema x", codigo_barras="555", vende_suelto="", iva="19")
        p = self.uno(f"SELECT * FROM productos WHERE id = {j['producto']['id']}")
        self.assertEqual((p["codigo_barras"], p["iva_tarifa"], p["vende_suelto"]), ("555", 19, 1))
        self.assertEqual(j["presentacion_id"], 0)


class TestAprenderBarras(Base):
    def test_aprende_al_pasar(self):
        fj = self.json_de(self.subir(factura([PREGA])).get_data(as_text=True))
        r = self.post(self.c, "/recepciones/importar/pasar",
                      {"factura_json": fj, "proveedor_id": str(self.prov), "producto_1": str(self.p75),
                       "presentacion_1": "0"}, follow_redirects=True)
        self.assertIn("Se guardó el código de barras", r.get_data(as_text=True))
        self.assertEqual(self.uno(f"SELECT codigo_barras c FROM productos WHERE id = {self.p75}")["c"], "7702184011621")

    def test_no_se_lo_quita_a_otro(self):
        con = self.db()
        con.execute("UPDATE productos SET codigo_barras = '7702184011621' WHERE id = 2")
        con.commit()
        con.close()
        fj = self.json_de(self.subir(factura([PREGA])).get_data(as_text=True))
        self.post(self.c, "/recepciones/importar/pasar",
                  {"factura_json": fj, "proveedor_id": str(self.prov), "producto_1": str(self.p75),
                   "presentacion_1": "0"})
        self.assertIsNone(self.uno(f"SELECT codigo_barras c FROM productos WHERE id = {self.p75}")["c"])
