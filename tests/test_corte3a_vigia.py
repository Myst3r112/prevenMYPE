"""Pruebas de integración del Corte 3A (Modo Vigía en RAM y Vista Espejo /supervisor)."""

from __future__ import annotations

import io
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

from backend import alerts_store
from backend.main import app
from backend.schemas import HallazgoGemini, RespuestaVisualGemini


class TestCorte3AVigia(unittest.TestCase):
    """Valida endpoints de alertas en RAM y vistas del Corte 3A."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def setUp(self) -> None:
        alerts_store.limpiar_sesion()

    def test_frontend_and_supervisor_routes(self) -> None:
        for ruta in [
            "/",
            "/supervisor",
            "/static/assets/logo.svg",
            "/static/js/vigia_camera.js",
            "/static/js/supervisor.js",
        ]:
            resp = self.client.get(ruta)
            self.assertEqual(resp.status_code, 200, f"Falló ruta {ruta}")

    def test_vigia_alert_lifecycle_in_ram(self) -> None:
        buf = io.BytesIO()
        Image.new("RGB", (320, 240), color=(90, 90, 90)).save(buf, format="JPEG")
        img_bytes = buf.getvalue()

        mock_resp = RespuestaVisualGemini(
            calidad_imagen="OK",
            mensaje_calidad="Escena clara.",
            resumen_espacio="Taller con cable expuesto.",
            hallazgos=[
                HallazgoGemini(
                    titulo="Cable energizado en charco",
                    descripcion_simple="Cable sin cubierta sobre piso húmedo.",
                    accion_correctiva="Corta la llave térmica y retira el cable.",
                    categoria_sst="Eléctrico",
                    gravedad_sunafil="MUY_GRAVE",
                    costo_estimado_tier="CERO_INMEDIATO",
                    box_2d=[200, 150, 600, 500],
                )
            ],
        )

        with patch("backend.main.analizar_imagen_sst", return_value=(mock_resp, "gemini-4-hydrogen")):
            resp = self.client.post(
                "/api/analizar-visual",
                data={
                    "rubro_ui": "taller_mecanico",
                    "region": "LIMA",
                    "tipo_empresa": "micro_remype",
                    "tramo_trabajadores": "1-10",
                    "origen": "vigia",
                    "camara_id": "CAM 02 · Almacén",
                },
                files={"imagen": ("frame.jpg", img_bytes, "image/jpeg")},
            )

        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        id_alerta = body.get("id_alerta")
        self.assertIsNotNone(id_alerta)

        alertas = self.client.get("/api/alertas")
        self.assertEqual(alertas.status_code, 200)
        items = alertas.json()
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["id_alerta"], id_alerta)
        self.assertEqual(items[0]["camara_id"], "CAM 02 · Almacén")
        self.assertEqual(items[0]["estado"], "ACTIVA")
        self.assertEqual(items[0]["gravedad_maxima"], "MUY_GRAVE")
        self.assertTrue(items[0]["snapshot_base64"])

        upd = self.client.post(
            f"/api/alertas/{id_alerta}/estado",
            json={"estado": "ATENDIDA"},
        )
        self.assertEqual(upd.status_code, 200)
        self.assertEqual(upd.json()["estado"], "ATENDIDA")

        cleared = self.client.delete("/api/alertas")
        self.assertEqual(cleared.status_code, 200)
        self.assertEqual(cleared.json()["eliminadas"], 1)

        self.assertEqual(self.client.get("/api/alertas").json(), [])


if __name__ == "__main__":
    unittest.main()
