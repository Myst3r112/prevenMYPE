"""Pruebas de integración del Corte 2 (Frontend estático + FastAPI TestClient)."""

from __future__ import annotations

import unittest

from fastapi.testclient import TestClient

from backend.main import app


class TestCorte2Frontend(unittest.TestCase):
    """Verifica que FastAPI sirve el frontend móvil HCI y mantiene intactos los endpoints /api/*."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(app)

    def test_root_serves_index_html(self) -> None:
        resp = self.client.get("/")
        self.assertEqual(resp.status_code, 200)
        self.assertIn("text/html", resp.headers.get("content-type", ""))
        self.assertIn("PrevénMYPE", resp.text)
        self.assertIn("/static/css/styles.css", resp.text)
        self.assertIn("/static/js/app.js", resp.text)

    def test_static_assets_served(self) -> None:
        rutas = [
            "/static/css/styles.css",
            "/static/js/api_client.js",
            "/static/js/canvas_overlay.js",
            "/static/js/reporte_ui.js",
            "/static/js/app.js",
        ]
        for ruta in rutas:
            resp = self.client.get(ruta)
            self.assertEqual(resp.status_code, 200, f"Falló asset {ruta}")

    def test_api_endpoints_and_docs_intact(self) -> None:
        health = self.client.get("/api/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json()["status"], "ok")

        catalogos = self.client.get("/api/catalogos")
        self.assertEqual(catalogos.status_code, 200)
        body = catalogos.json()
        self.assertEqual(len(body["rubros"]), 6)
        self.assertEqual(body["umbral_legal_trabajadores"], 20)

        docs = self.client.get("/docs")
        self.assertEqual(docs.status_code, 200)


if __name__ == "__main__":
    unittest.main()
