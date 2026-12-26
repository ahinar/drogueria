"""
PRUEBAS DE LA VERSIÓN 1.1.27 (pedidos de Fernando del 13 de diciembre de 2026)
  1. Humedad obligatoria al registrar la temperatura (zonas que controlan humedad).
  2. Fila «Promedio del mes» en la planilla mensual de temperatura (sin contar los días vacíos).
  3. PDF con membrete en TODAS las hojas y «Página N de M».
  4. «Buscar foto»: causa real del error, «está en la otra base», comparar el nombre.
  5. Fotos en lote.
  6. Precios de la competencia (ficha, reporte y aviso de la recepción).
  (El aviso de «cambios sin guardar» de la ficha se prueba con el navegador: es JavaScript.)
"""
import io
import json
import sys
import urllib.error
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_fase1 import BaseFase1
from test_reportes import BaseReportes
from test_version_1116 import _png_chiquito


# =====================================================================
# 1. HUMEDAD OBLIGATORIA
# =====================================================================
class TestHumedadObligatoria(BaseFase1):
    def setUp(self):
        super().setUp()
        con = self.db()
        con.execute("UPDATE zonas_temperatura SET controla_humedad = 1, humedad_min = 35, humedad_max = 70, "
                    "horarios = '00:01,12:00', dias_semana = '1,2,3,4,5,6,7' WHERE nombre = 'Ambiente'")
        con.execute("UPDATE zonas_temperatura SET controla_humedad = 0, activa = 1, horarios = '00:01,12:00', "
                    "dias_semana = '1,2,3,4,5,6,7', temp_min = 2, temp_max = 8 WHERE nombre <> 'Ambiente'")
        con.commit()
        con.close()
        self.zona = self.uno("SELECT id FROM zonas_temperatura WHERE nombre = 'Ambiente'")["id"]
        self.otra = self.uno("SELECT id FROM zonas_temperatura WHERE nombre <> 'Ambiente' LIMIT 1")["id"]

    def lecturas(self, zona):
        return self.uno("SELECT COUNT(*) AS n FROM temperatura_registros WHERE zona_id = ?", zona)["n"]

    def test_sin_humedad_no_guarda(self):
        r = self.post(self.c, f"/temperaturas/api/registrar/{self.zona}", {"temperatura": "22"})
        self.assertFalse(r.get_json()["ok"])
        self.assertIn("Falta la humedad", r.get_json()["error"])
        self.assertEqual(self.lecturas(self.zona), 0)

    def test_humedad_fuera_de_0_a_100(self):
        r = self.post(self.c, f"/temperaturas/api/registrar/{self.zona}", {"temperatura": "22", "humedad": "150"})
        self.assertIn("entre 0 y 100", r.get_json()["error"])
        self.assertEqual(self.lecturas(self.zona), 0)

    def test_con_humedad_guarda(self):
        r = self.post(self.c, f"/temperaturas/api/registrar/{self.zona}", {"temperatura": "22", "humedad": "55"})
        self.assertTrue(r.get_json()["ok"], r.get_json())
        self.assertEqual(self.uno("SELECT humedad FROM temperatura_registros")["humedad"], 55)

    def test_zona_sin_humedad_sigue_igual(self):
        r = self.post(self.c, f"/temperaturas/api/registrar/{self.otra}", {"temperatura": "5"})
        self.assertTrue(r.get_json()["ok"], r.get_json())

    def test_pantalla_marca_obligatorio(self):
        html = self.c.get(f"/temperaturas/registrar/{self.zona}").get_data(as_text=True)
        self.assertRegex(html, r'name="humedad" required')


# =====================================================================
# 2. PROMEDIO DEL MES
# =====================================================================
class TestPromedioMes(BaseFase1):
    def test_calculo_sin_dias_vacios(self):
        from app.reportes import promedios_del_mes
        por_dia = {
            (1, "am"): {"temperatura": 20.0, "humedad": 50.0},
            (2, "am"): {"temperatura": 22.0, "humedad": None},     # lectura vieja sin humedad
            (1, "pm"): {"temperatura": 25.0, "humedad": 60.0},
            # día 3: no se abrió → no está (no cuenta como 0)
        }
        p = promedios_del_mes(por_dia, ["am", "pm"])
        self.assertEqual(p["am"]["temp"], 21.0)          # (20 + 22) / 2, no / 3
        self.assertEqual(p["am"]["hum"], 50.0)           # solo la que tiene humedad
        self.assertEqual((p["am"]["n_temp"], p["am"]["n_hum"]), (2, 1))
        self.assertEqual(p["pm"]["temp"], 25.0)

    def test_mes_vacio(self):
        from app.reportes import promedios_del_mes
        p = promedios_del_mes({}, ["am", "pm"])
        self.assertIsNone(p["am"]["temp"])               # sin datos: «—», no 0
        self.assertEqual(p["am"]["n_temp"], 0)

    def test_sale_en_el_pdf(self):
        from pypdf import PdfReader
        zona = self.uno("SELECT id FROM zonas_temperatura WHERE nombre = 'Ambiente'")["id"]
        hoy = date.today()
        con = self.db()
        for dia, hora, t, h in ((1, 9, 20, 50), (2, 9, 22, 60), (1, 18, 24, 55)):
            f = f"{hoy.year:04d}-{hoy.month:02d}-{dia:02d} {hora:02d}:00:00"
            con.execute("INSERT INTO temperatura_registros (zona_id, fecha, temperatura, humedad, dentro_de_rango, "
                        "usuario_nombre, creado_en) VALUES (?,?,?,?,1,'Prueba',?)", (zona, f, t, h, f))
        con.commit()
        con.close()
        r = self.c.get(f"/reportes/temperaturas/mensual/pdf?zona_id={zona}&mes={hoy.month}&anio={hoy.year}")
        self.assertEqual(r.status_code, 200)
        texto = "".join(p.extract_text() for p in PdfReader(io.BytesIO(r.data)).pages)
        self.assertIn("Prom", texto)
        self.assertIn("21.0", texto)                     # mañana: (20 + 22) / 2
        self.assertIn("2 días", texto)
        self.assertIn("24.0", texto)                     # tarde: una sola lectura
        self.assertIn("1 día", texto)


# =====================================================================
# 3. PDF CON MEMBRETE EN TODAS LAS HOJAS
# =====================================================================
class TestMembrete(BaseReportes):
    def test_semaforo_varias_hojas(self):
        from pypdf import PdfReader
        con = self.db()
        con.execute("INSERT OR REPLACE INTO config (clave, valor) VALUES ('razon_social', 'FERVIFARMA DROGUERIA')")
        con.execute("INSERT OR REPLACE INTO config (clave, valor) VALUES ('nit', '35536765-4')")
        con.commit()
        con.close()
        vence = (date.today() + timedelta(days=400)).isoformat()
        for n in range(140):                              # muchos lotes: varias hojas
            self.lote(1, f"L{n:03d}", vence, 5)
        r = self.c.get("/reportes/vencimientos/pdf")
        self.assertEqual(r.status_code, 200)
        hojas = PdfReader(io.BytesIO(r.data)).pages
        self.assertGreater(len(hojas), 1)
        for i, h in enumerate(hojas, start=1):
            t = h.extract_text()
            self.assertIn("FERVIFARMA DROGUERIA", t, f"hoja {i} sin membrete")
            self.assertIn("35536765-4", t)
            self.assertIn(f"Página {i} de {len(hojas)}", t)
            self.assertIn("Código", t)                    # los títulos de la tabla se repiten

    def test_margenes(self):
        from reportlab.lib.pagesizes import A4
        from reportlab.lib.units import cm
        from reportlab.platypus import Paragraph, SimpleDocTemplate
        from reportlab.lib.styles import getSampleStyleSheet
        from app.pdf_utils import construir_pdf
        doc = SimpleDocTemplate(io.BytesIO(), pagesize=A4, leftMargin=0.5 * cm, rightMargin=0.5 * cm,
                                topMargin=0.5 * cm, bottomMargin=0.5 * cm)
        with self.ctx():
            construir_pdf(doc, [Paragraph("hola", getSampleStyleSheet()["Normal"])])
        self.assertGreaterEqual(doc.leftMargin, 1.5 * cm)
        self.assertGreaterEqual(doc.bottomMargin, 1.6 * cm)
        self.assertGreater(doc.topMargin, 3 * cm)         # deja espacio para el membrete


# =====================================================================
# 4. BUSCAR FOTO
# =====================================================================
class TestBuscarFoto(BaseReportes):
    def falso(self, respuestas):
        """respuestas: {parte de la dirección: bytes, Exception o (código, cuerpo)}."""
        def bajar(url, maximo=None):
            for parte, valor in respuestas.items():
                if parte in url:
                    if isinstance(valor, Exception):
                        raise valor
                    if isinstance(valor, tuple):
                        raise urllib.error.HTTPError(url, valor[0], "x", {}, io.BytesIO(valor[1]))
                    return valor
            raise urllib.error.HTTPError(url, 404, "no", {}, io.BytesIO(b"{}"))
        return mock.patch("app.foto_codigo._bajar", side_effect=bajar)

    def test_esta_en_la_otra_base(self):
        """Caso real del Pond's: Beauty dice «está en food»; se busca allá."""
        from app.foto_codigo import FUENTES, buscar_foto
        otra = json.dumps({"status": 0, "status_verbose": "product found with a different product type: beauty"})
        ficha = json.dumps({"status": 1, "product": {"product_name": "Crema pons C 50g", "brands": "Pond's",
                                                     "image_front_url": "https://img/pons.jpg"}})
        # Food (la primera) dice «está en beauty»; beauty lo tiene
        with self.falso({"openfoodfacts": (404, otra.encode()), "openbeautyfacts": ficha.encode(),
                         "img/pons": _png_chiquito()}):
            r = buscar_foto("7501056326265")
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["fuente"], "Open Beauty Facts")
        self.assertEqual(r["marca"], "Pond's")
        self.assertEqual(FUENTES[0][2], "food")

    def test_causa_real_demora(self):
        from app.foto_codigo import buscar_foto
        with mock.patch("app.foto_codigo.time.sleep"), \
                self.falso({"open": urllib.error.URLError(TimeoutError("timed out"))}):
            r = buscar_foto("7501056326265")
        self.assertFalse(r["ok"])
        self.assertIn("se demoró", r["error"])

    def test_causa_real_ocupada_y_reintenta(self):
        from app.foto_codigo import buscar_foto
        llamadas = []
        ficha = json.dumps({"status": 1, "product": {"product_name": "X", "image_front_url": "https://img/x.png"}})

        def bajar(url, maximo=None):
            llamadas.append(url)
            if "openfoodfacts" in url and sum("openfoodfacts" in u for u in llamadas) == 1:
                raise urllib.error.HTTPError(url, 503, "ocupada", {}, io.BytesIO(b""))
            if "openfoodfacts" in url:
                return ficha.encode()
            return _png_chiquito()
        with mock.patch("app.foto_codigo.time.sleep"), mock.patch("app.foto_codigo._bajar", side_effect=bajar):
            r = buscar_foto("7501056326265")
        self.assertTrue(r["ok"], r)                       # el reintento sí la trajo

    def test_existe_sin_foto(self):
        from app.foto_codigo import buscar_foto
        ficha = json.dumps({"status": 1, "product": {"product_name": "Dolex"}})
        with self.falso({"openfoodfacts": ficha.encode()}):
            r = buscar_foto("7702057000001")
        self.assertIn("nadie le ha subido foto", r["error"])

    def test_parecido(self):
        from app.foto_codigo import parecido
        self.assertEqual(parecido("Crema pons C 50g", "PONDS UNL C EXTRACTO DE PEPINO X 50G", "Pond's")[1], "si")
        self.assertEqual(parecido("Crema pons C 100g", "PONDS UNL C EXTRACTO DE PEPINO X 50G")[1], "no")
        self.assertEqual(parecido("Galletas Festival", "PONDS UNL C EXTRACTO DE PEPINO X 50G")[1], "no")
        self.assertEqual(parecido("Jabón Intibon", "JABON INTIBON FRASCO 55 GR")[1], "si")

    def test_api_dice_si_se_parece(self):
        ficha = json.dumps({"status": 1, "product": {"product_name": "Acetaminofen 500 mg",
                                                     "image_front_url": "https://img/a.png"}})
        with self.falso({"openfoodfacts": ficha.encode(), "img/a": _png_chiquito()}):
            r = self.c.get("/productos/api/foto-codigo?codigo=7701234567890&nombre=ACETAMINOFEN%20500%20MG")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers["X-Parecido"], "si")

    def test_ficha_tiene_google_y_pegar(self):
        html = self.pagina_con_js(self.c, "/productos/1/editar")
        self.assertIn("btn-foto-google", html)
        self.assertIn("tbs=isz:l", html)                  # fotos grandes
        self.assertIn("'paste'", html)                    # pegar con Ctrl + V
        self.assertIn("foto-sugerida", html)


# =====================================================================
# 5. FOTOS EN LOTE
# =====================================================================
class TestFotosLote(BaseReportes):
    def test_lista_y_guardar(self):
        con = self.db()
        con.execute("UPDATE productos SET codigo_barras = '7701234567890', imagen = NULL WHERE id = 1")
        con.execute("UPDATE productos SET codigo_barras = NULL, imagen = NULL WHERE id = 2")
        con.commit()
        con.close()
        html = self.c.get("/productos/fotos-lote").get_data(as_text=True)
        self.assertIn('data-codigo="7701234567890"', html)
        self.assertIn("sin código de barras", html)      # el 2 no se puede buscar
        r = self.post(self.c, "/productos/1/foto", {"imagen": (io.BytesIO(_png_chiquito()), "foto.png")},
                      content_type="multipart/form-data")
        self.assertTrue(r.get_json()["ok"], r.get_json())
        self.assertTrue(self.uno("SELECT imagen FROM productos WHERE id = 1")["imagen"])
        self.assertIn("Fotos en lote", self.c.get("/productos/").get_data(as_text=True))

    def test_solo_jefes(self):
        self.crear_usuario(self.c, "vende", "vendedor")
        c2 = self.cliente()
        self.entrar(c2, "vende")
        self.assertNotEqual(c2.get("/productos/fotos-lote").status_code, 200)


# =====================================================================
# 6. PRECIOS DE LA COMPETENCIA
# =====================================================================
class TestCompetencia(BaseReportes):
    def setUp(self):
        super().setUp()
        con = self.db()
        # Producto 2: $11.900 con IVA 19 % → $10.000 sin IVA. Costo: lote a $100… se pone 8.000.
        con.execute("UPDATE productos SET nombre = 'PONDS C PEPINO 50G' WHERE id = 2")
        con.commit()
        con.close()
        vence = (date.today() + timedelta(days=400)).isoformat()
        self.lote(2, "P1", vence, 10)
        con = self.db()
        con.execute("UPDATE lotes SET costo_unitario = 8000 WHERE producto_id = 2")
        con.commit()
        con.close()

    def anotar(self, precio, lugar="Locatel", fecha=None, prod=2):
        return self.post(self.c, f"/productos/{prod}/competencia",
                         {"precio": precio, "lugar": lugar, "fecha": fecha or date.today().isoformat()})

    def test_anotar_y_comparar(self):
        j = self.anotar("$ 10.000").get_json()           # ellos: $10.000; nosotros: $11.900
        self.assertTrue(j["ok"], j)
        p = j["precios"][0]
        self.assertEqual(p["precio"], 10000)
        self.assertEqual(p["estado"], "caro")             # somos 19 % más caros
        self.assertAlmostEqual(p["diferencia"], 19.0, places=1)
        self.assertEqual(j["ganancia"], 20.0)             # (10.000 − 8.000) / 10.000
        # Si lo vendiéramos a $10.000 (8.403 sin IVA) ganaríamos ~4,8 %
        self.assertAlmostEqual(p["ganancia_a_su_precio"], 4.8, places=1)
        self.assertIn("Locatel", j["lugares"])
        self.assertTrue(any("farmatodo" in b["url"] for b in j["buscar"]))

    def test_validaciones(self):
        self.assertIn("números", self.anotar("abc").get_json()["error"])
        self.assertIn("dónde", self.anotar("1000", lugar="").get_json()["error"])
        manana = (date.today() + timedelta(days=1)).isoformat()
        self.assertIn("después de hoy", self.anotar("1000", fecha=manana).get_json()["error"])

    def test_borrar(self):
        j = self.anotar("10000").get_json()
        r = self.post(self.c, f"/productos/competencia/{j['precios'][0]['id']}/borrar", {})
        self.assertTrue(r.get_json()["ok"])
        self.assertEqual(r.get_json()["precios"], [])

    def test_otra_presentacion(self):
        """Se anotó por caja x 10; hoy el POS vende por unidad → se compara la unidad."""
        con = self.db()
        con.execute("INSERT INTO precios_competencia (producto_id, precio, lugar, fecha, presentacion, factor, "
                    "creado_en) VALUES (2, 100000, 'Farmatodo', ?, 'Caja x 10', 10, ?)",
                    (date.today().isoformat(), datetime.now().isoformat()))
        con.commit()
        con.close()
        j = self.c.get("/productos/2/competencia").get_json()
        self.assertEqual(j["precios"][0]["equivalente"], 10000)

    def test_reporte(self):
        self.anotar("10000")                              # producto 2: más caro
        vieja = (date.today() - timedelta(days=120)).isoformat()
        self.anotar("2000", lugar="Esquina", fecha=vieja, prod=1)   # producto 1 ($1.000): más barato y viejo
        html = self.c.get("/reportes/competencia").get_data(as_text=True)
        self.assertIn("PONDS C PEPINO 50G", html)
        self.assertIn("más caro", html)
        self.assertIn("más barato", html)
        viejos = self.c.get("/reportes/competencia?filtro=viejos").get_data(as_text=True)
        self.assertIn("Esquina", viejos)
        self.assertNotIn("PONDS C PEPINO 50G", viejos)
        self.assertIn("Precios vs competencia", self.c.get("/reportes/").get_data(as_text=True))

    def test_reporte_pierde_sin_competencia(self):
        con = self.db()
        con.execute("UPDATE lotes SET costo_unitario = 12000 WHERE producto_id = 2")   # cuesta más de lo que se vende
        con.commit()
        con.close()
        html = self.c.get("/reportes/competencia?filtro=pierde").get_data(as_text=True)
        self.assertIn("PONDS C PEPINO 50G", html)

    def test_info_para_la_recepcion(self):
        self.anotar("10000")
        p = self.c.get("/pos/api/producto/2").get_json()["producto"]
        self.assertEqual(p["competencia"]["lugar"], "Locatel")
        self.assertEqual(p["competencia"]["dias"], 0)
        self.assertIn("🏪 Competencia", self.pagina_con_js(self.c, "/recepciones/nueva"))

    def test_pestana_en_la_ficha(self):
        html = self.pagina_con_js(self.c, "/productos/2/editar")
        self.assertIn('data-tab="competencia"', html)
        self.assertIn("comp-anotar", html)
        # Los campos de la pestaña no tienen name: no se mandan con Guardar del producto
        self.assertNotIn('name="comp', html)


# =====================================================================
# VERSIÓN 1.1.28: barra de búsqueda limpia después de vender
# =====================================================================
class TestBarraLimpiaDespuesDeVender(BaseReportes):
    def test_nueva_venta_limpia_la_barra(self):
        js = (Path(__file__).resolve().parent.parent / "static" / "js" / "pos_carrito.js").read_text(encoding="utf-8")
        self.assertIn("function cerrarPagoYEmpezarOtra()", js)
        self.assertIn("$('exito-nueva').addEventListener('click', cerrarPagoYEmpezarOtra)", js)
        # Cancelar el cobro NO borra la búsqueda
        self.assertIn("$('pago-cancelar').addEventListener('click', cerrarPago)", js)
