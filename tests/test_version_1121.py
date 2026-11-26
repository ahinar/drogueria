"""
PRUEBAS DE LA VERSIÓN 1.1.21 (lo que encontró Fernando el 18 y el 24 de noviembre)
==================================================================================
  1. TestCodigoDesactivado: «ese código de barras ya lo tiene otro producto»... y no
     aparecía ninguno, porque era de un producto DESACTIVADO. Ahora el aviso dice cuál,
     hay botón para quitárselo, y el POS, la Recepción y la lista de Productos lo dicen.
  2. TestBilletes: al cobrar, los billetes se SUMAN (2 × $20.000 = $40.000).
  3. TestCorregirLinea: «✎ Corregir» una línea de recepción ya guardada (caso del
     bisoprolol: 2 cajas x 30 registradas como 2 tabletas), con el lote, el kardex,
     el costo y las cuentas por pagar.
  4. TestAvisoCaja: en la recepción, «⚠️ ¿Llegó en caja?» si el costo de una unidad
     sale más caro que su precio de venta.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_fase2_ventas import FUTURO
from test_reportes import BaseReportes


# =====================================================================
# 1. CÓDIGO DE BARRAS DE UN PRODUCTO DESACTIVADO
# =====================================================================
class TestCodigoDesactivado(BaseReportes):
    CODIGO = "7702771260111"

    def setUp(self):
        super().setUp()
        con = self.db()
        con.execute("UPDATE productos SET codigo_barras = ?, activo = 0 WHERE id = 2", (self.CODIGO,))
        con.commit()
        con.close()
        self.nombre2 = self.uno("SELECT nombre FROM productos WHERE id = 2")["nombre"]

    def datos(self, **extra):
        p = self.uno("SELECT * FROM productos WHERE id = 1")
        d = {"nombre": p["nombre"], "codigo_barras": self.CODIGO, "precio_unidad": "1000", "vende_suelto": "1",
             "venta_defecto": "", "iva_tipo": "excluido", "maneja_vencimiento": "1", "formato": "presentaciones"}
        d.update(extra)
        return d

    def test_el_aviso_dice_cual_y_que_esta_desactivado(self):
        r = self.post(self.c, "/pos/api/producto/1/editar", self.datos(_solo_revisar="1"))
        j = r.get_json()
        self.assertFalse(j["ok"])
        self.assertIn(self.nombre2, j["error"])
        self.assertIn("desactivado", j["error"])
        self.assertEqual(j["codigo_ocupado"]["codigo"], self.CODIGO)
        self.assertFalse(j["codigo_ocupado"]["activo"])

    def test_quitarselo_y_ponerselo_a_este(self):
        j = self.post(self.c, "/pos/api/producto/1/quitar-codigo-barras", {"codigo": self.CODIGO}).get_json()
        self.assertTrue(j["ok"], j)
        self.assertEqual(j["quitado_a"], [self.nombre2])
        self.assertIsNone(self.uno("SELECT codigo_barras c FROM productos WHERE id = 2")["c"])
        # Ahora sí se guarda
        self.assertTrue(self.post(self.c, "/pos/api/producto/1/editar", self.datos()).get_json()["ok"])
        self.assertEqual(self.uno("SELECT codigo_barras c FROM productos WHERE id = 1")["c"], self.CODIGO)
        # Queda en la bitácora
        self.assertEqual(self.uno("SELECT COUNT(*) n FROM bitacora WHERE accion = 'codigo_barras_quitado'")["n"], 1)

    def test_tambien_el_codigo_de_una_caja(self):
        con = self.db()
        con.execute("UPDATE productos SET codigo_barras = NULL WHERE id = 2")
        u = con.execute("INSERT INTO unidades_medida (nombre, cantidad, activo, creado_en) "
                        "VALUES ('CAJA X 30', 30, 1, '2026-01-01')").lastrowid
        con.execute("INSERT INTO producto_presentaciones (producto_id, unidad_id, factor, precio_venta, codigo_barras, "
                    "creado_en) VALUES (2, ?, 30, 9000, ?, '2026-01-01')", (u, self.CODIGO))
        con.commit()
        con.close()
        j = self.post(self.c, "/pos/api/producto/1/editar", self.datos(_solo_revisar="1")).get_json()
        self.assertIn("CAJA X 30", j["error"])
        self.post(self.c, "/pos/api/producto/1/quitar-codigo-barras", {"codigo": self.CODIGO})
        self.assertIsNone(self.uno(f"SELECT codigo_barras c FROM producto_presentaciones WHERE unidad_id = {u}")["c"])

    def test_ficha_completa_ya_no_deja_repetir(self):
        from app.presentaciones import validar
        with self.app.test_request_context():
            errores = validar([], None, 1, self.CODIGO)
        self.assertTrue(any(self.nombre2 in e for e in errores))

    def test_pos_y_recepcion_avisan_al_escanear(self):
        self.lote(1, "L1", FUTURO, 10)
        self.abrir_caja()
        j = self.c.get("/pos/api/productos?q=" + self.CODIGO).get_json()
        self.assertEqual(j["productos"], [])
        self.assertIn("DESACTIVADO", j["desactivado"])
        self.assertIn(self.nombre2, j["desactivado"])
        j = self.c.get("/recepciones/api/buscar-barras?codigo=" + self.CODIGO).get_json()
        self.assertTrue(j["desactivado"])
        self.assertIn(self.nombre2, j["error"])
        # Un código que no existe sigue diciendo lo de antes
        self.assertIsNone(self.c.get("/pos/api/productos?q=999999999").get_json()["desactivado"])

    def test_lista_de_productos(self):
        html = self.c.get("/productos/?q=" + self.CODIGO).get_data(as_text=True)
        self.assertIn("desactivado", html)
        self.assertIn("filtro=inactivos", html)
        html = self.c.get("/productos/?vista=lista&filtro=inactivos&q=" + self.CODIGO).get_data(as_text=True)
        self.assertIn(self.nombre2, html)

    def test_lista_busca_codigo_de_la_caja(self):
        con = self.db()
        u = con.execute("INSERT INTO unidades_medida (nombre, cantidad, activo, creado_en) "
                        "VALUES ('CAJA X 30', 30, 1, '2026-01-01')").lastrowid
        con.execute("INSERT INTO producto_presentaciones (producto_id, unidad_id, factor, precio_venta, codigo_barras, "
                    "creado_en) VALUES (1, ?, 30, 9000, '5550001', '2026-01-01')", (u,))
        con.commit()
        con.close()
        nombre1 = self.uno("SELECT nombre FROM productos WHERE id = 1")["nombre"]
        self.assertIn(nombre1, self.c.get("/productos/?vista=lista&q=5550001").get_data(as_text=True))

    def test_la_ventana_trae_el_boton(self):
        self.lote(1, "L1", FUTURO, 10)
        self.abrir_caja()
        html = self.pagina_con_js(self.c, "/pos/")
        self.assertIn("ofrecerQuitarCodigo", html)
        self.assertIn("/quitar-codigo-barras", html)


# =====================================================================
# 2. LOS BILLETES SE SUMAN
# =====================================================================
class TestBilletes(BaseReportes):
    def test_botones_que_suman(self):
        self.lote(1, "L1", FUTURO, 10)
        self.abrir_caja()
        html = self.pagina_con_js(self.c, "/pos/")
        self.assertIn('data-monto="2000">+$2.000', html)
        self.assertIn('data-monto="borrar"', html)
        self.assertIn('id="pago-billetes"', html)
        self.assertIn("BILLETES QUE SE SUMAN", html)


# =====================================================================
# 3. CORREGIR UNA LÍNEA DE RECEPCIÓN (caso del bisoprolol)
# =====================================================================
class TestCorregirLinea(BaseReportes):
    def setUp(self):
        super().setUp()
        # 2 «tabletas» a $18.000 cada una (en realidad eran 2 CAJAS x 30)
        self.recepcion(estado="cuarentena", costo=18000, cantidad=2)
        self.rid = self.uno("SELECT MAX(id) i FROM recepciones")["i"]
        self.lid = self.uno(f"SELECT id FROM recepcion_lineas WHERE recepcion_id = {self.rid}")["id"]
        self.url = f"/recepciones/{self.rid}/linea/{self.lid}/corregir"

    def aprobar(self):
        self.post(self.c, f"/recepciones/{self.rid}/aprobar", {})
        return self.uno(f"SELECT * FROM lotes WHERE recepcion_linea_id = {self.lid}")

    def corregir(self, **extra):
        datos = {"viene_en": "otra", "factor_otro": "30", "cantidad": "2", "total": "36.000",
                 "motivo": "Eran 2 cajas x 30"}
        datos.update(extra)
        return self.post(self.c, self.url, datos, follow_redirects=True)

    def test_pantalla_y_enlace(self):
        html = self.c.get(f"/recepciones/{self.rid}").get_data(as_text=True)
        self.assertIn(self.url, html)
        self.assertIn("✎ Corregir", html)
        html = self.c.get(self.url).get_data(as_text=True)
        self.assertIn("¿En qué llegó?", html)
        self.assertIn("$36.000", html)

    def test_aprobada_corrige_lote_kardex_y_costo(self):
        lote = self.aprobar()
        self.assertEqual((lote["cantidad_disponible"], lote["costo_unitario"]), (2, 18000))
        r = self.corregir(disponible="60")
        self.assertIn("Línea corregida", r.get_data(as_text=True))
        lote = self.uno(f"SELECT * FROM lotes WHERE id = {lote['id']}")
        self.assertEqual((lote["cantidad_inicial"], lote["cantidad_disponible"]), (60, 60))
        self.assertAlmostEqual(lote["costo_unitario"], 600)                 # $36.000 ÷ 60
        ln = self.uno(f"SELECT * FROM recepcion_lineas WHERE id = {self.lid}")
        self.assertEqual((ln["cantidad_recibida"], ln["factor"], ln["presentacion"]), (60, 30, "Caja x 30"))
        self.assertIn("[Corregida", ln["observaciones"])
        mov = self.uno(f"SELECT * FROM movimientos_inventario WHERE lote_id = {lote['id']} AND tipo = 'ajuste'")
        self.assertEqual(mov["cantidad"], 58)
        self.assertEqual(self.uno("SELECT COUNT(*) n FROM bitacora WHERE accion = 'recepcion_linea_corregida'")["n"], 1)
        # Ya se puede vender la caja: hay 60 tabletas
        self.abrir_caja()
        import json
        j = self.post(self.c, "/pos/api/cobrar", {"carrito": json.dumps([{"producto_id": 1, "cantidad": 30}]),
                                                  "forma_pago": "efectivo", "monto_recibido": ""}).get_json()
        self.assertTrue(j["ok"], j)

    def test_en_cuarentena_solo_la_linea(self):
        self.corregir()
        ln = self.uno(f"SELECT * FROM recepcion_lineas WHERE id = {self.lid}")
        self.assertEqual(ln["cantidad_recibida"], 60)
        lote = self.aprobar()                                  # al aprobar, el lote ya nace bien
        self.assertEqual((lote["cantidad_disponible"], lote["costo_unitario"]), (60, 600))

    def test_cuentas_por_pagar(self):
        con = self.db()
        con.execute(f"UPDATE recepciones SET pago_estado = 'pendiente', total_pagar = 36000 WHERE id = {self.rid}")
        con.commit()
        con.close()
        self.corregir(total="40000")
        self.assertEqual(self.uno(f"SELECT total_pagar t FROM recepciones WHERE id = {self.rid}")["t"], 40000)

    def test_pagada_no_cambia_el_valor(self):
        con = self.db()
        con.execute(f"UPDATE recepciones SET pago_estado = 'pagada', total_pagar = 36000 WHERE id = {self.rid}")
        con.commit()
        con.close()
        r = self.corregir(total="40000")
        self.assertIn("ya está pagada", r.get_data(as_text=True))
        self.assertEqual(self.uno(f"SELECT cantidad_recibida c FROM recepcion_lineas WHERE id = {self.lid}")["c"], 2)

    def test_falta_motivo(self):
        r = self.corregir(motivo="")
        self.assertIn("motivo", r.get_data(as_text=True))
        self.assertEqual(self.uno(f"SELECT cantidad_recibida c FROM recepcion_lineas WHERE id = {self.lid}")["c"], 2)

    def test_aviso_si_ya_se_ajusto_a_mano(self):
        lote = self.aprobar()
        self.post(self.c, f"/inventario/lotes/{lote['id']}/ajustar", {"cantidad": "60", "motivo": "Eran cajas"})
        html = self.c.get(self.url).get_data(as_text=True)
        self.assertIn("ya tuvo ajustes a mano", html)
        self.assertIn("+58", html)

    def test_auxiliar_no_puede(self):
        self.crear_usuario(self.c, "aux", "auxiliar")
        c2 = self.cliente()
        self.entrar(c2, "aux")
        self.assertEqual(c2.get(self.url).status_code, 403)
        self.assertNotIn("✎ Corregir", c2.get(f"/recepciones/{self.rid}").get_data(as_text=True))


# =====================================================================
# 4. «¿LLEGÓ EN CAJA?» AL RECIBIR
# =====================================================================
class TestAvisoCaja(BaseReportes):
    def test_la_recepcion_trae_el_aviso(self):
        html = self.pagina_con_js(self.c, "/recepciones/nueva")
        self.assertIn("¿Llegó en caja?", html)
        self.assertIn("dataset.precio", html)
        css = (Path(__file__).resolve().parent.parent / "static" / "css" / "app.css").read_text(encoding="utf-8")
        self.assertIn(".linea-costo-cambio.alerta", css)
