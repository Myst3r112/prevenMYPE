"""Pruebas unitarias del Agente Prevencionista SST con Function Calling nativo."""

from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import agent_service
from backend.main import app


class _FakeModels:
    def __init__(self, invocar_tools: bool = True) -> None:
        self.invocar_tools = invocar_tools

    def generate_content(self, model: str, contents, config):  # noqa: ANN001
        if self.invocar_tools and getattr(config, "tools", None):
            tools_by_name = {fn.__name__: fn for fn in config.tools}
            if "herramienta_consultar_mtpe" in tools_by_name:
                tools_by_name["herramienta_consultar_mtpe"]("taller_mecanico", "LIMA")
            if "herramienta_buscar_ley_sst" in tools_by_name:
                tools_by_name["herramienta_buscar_ley_sst"]("tablero electrico sin tapa", "Electrico")
            if "herramienta_calcular_multa_sunafil" in tools_by_name:
                tools_by_name["herramienta_calcular_multa_sunafil"]("micro_remype", "1-10", ["MUY_GRAVE"])
            if "herramienta_obligaciones_mype" in tools_by_name:
                tools_by_name["herramienta_obligaciones_mype"]("micro_remype", "1-10")
        return SimpleNamespace(
            text=(
                "Te recomiendo empezar hoy mismo por despejar el pasillo y cubrir el tablero. "
                "Recuerda que esta guía preventiva no certifica que Cumples una inspección oficial."
            )
        )


class _FakeClient:
    def __init__(self, *args, **kwargs) -> None:  # noqa: ANN002, ANN003
        self.models = _FakeModels(invocar_tools=True)


class TestAgentePrevencionista(unittest.TestCase):
    def test_cuatro_herramientas_deterministas(self) -> None:
        res_mtpe = agent_service.herramienta_consultar_mtpe("taller_mecanico", "LIMA")
        self.assertIn("total_accidentes_mortales", res_mtpe)
        self.assertGreaterEqual(res_mtpe["total_accidentes_mortales"], 0)

        res_ley = agent_service.herramienta_buscar_ley_sst("extintor y cables electricos", "Electrico")
        self.assertGreaterEqual(res_ley["total_citas"], 1)
        self.assertIn("norma", res_ley["citas"][0])

        res_sunafil = agent_service.herramienta_calcular_multa_sunafil(
            "micro_remype", "1-10", ["MUY_GRAVE", "GRAVE"]
        )
        self.assertEqual(res_sunafil["uit_2026_soles"], 5500)
        self.assertGreater(res_sunafil["total_soles"], 0)
        self.assertGreater(res_sunafil["ahorro_estimado_soles"], 0)

        res_oblig_menor = agent_service.herramienta_obligaciones_mype("micro_remype", "1-10")
        self.assertFalse(res_oblig_menor["umbral_20_trabajadores_superado"])
        self.assertFalse(res_oblig_menor["requiere_risst"])
        self.assertEqual(res_oblig_menor["registros_obligatorios_cantidad"], 3)

        res_oblig_mayor = agent_service.herramienta_obligaciones_mype("pequena_remype", "20-50")
        self.assertTrue(res_oblig_mayor["umbral_20_trabajadores_superado"])
        self.assertTrue(res_oblig_mayor["requiere_risst"])
        self.assertEqual(res_oblig_mayor["registros_obligatorios_cantidad"], 5)

    def test_endpoint_agente_consultar_con_mock_gemini(self) -> None:
        agent_service._agotados_hoy.clear()
        payload = {
            "perfil": {
                "rubro_ui": "taller_mecanico",
                "region": "LIMA",
                "tipo_empresa": "micro_remype",
                "tramo_trabajadores": "1-10",
            },
            "pregunta": "¿Qué debo corregir hoy sin gastar dinero y cuánto ahorro si subsano?",
            "historial": [
                {"rol": "usuario", "texto": "Hola agente"},
                {"rol": "agente", "texto": "Hola, estoy listo para ayudarte."},
            ],
            "contexto_hallazgos": [
                "[CAM 01] MUY_GRAVE: Tablero eléctrico abierto — Cerrar y señalizar"
            ],
        }

        with (
            patch("backend.agent_service.get_gemini_api_keys", return_value=["fake-key-test"]),
            patch("backend.agent_service.is_gemini_configured", return_value=True),
            patch("backend.agent_service.genai.Client", _FakeClient),
            TestClient(app) as client,
        ):
            resp = client.post("/api/agente/consultar", json=payload)
            self.assertEqual(resp.status_code, 200, resp.text)
            data = resp.json()

            self.assertIn("respuesta", data)
            self.assertNotIn("cumples", data["respuesta"].lower())
            self.assertEqual(
                set(data["herramientas_usadas"]),
                {
                    "herramienta_consultar_mtpe",
                    "herramienta_buscar_ley_sst",
                    "herramienta_calcular_multa_sunafil",
                    "herramienta_obligaciones_mype",
                },
            )
            self.assertGreaterEqual(len(data["citas_legales"]), 1)
            self.assertTrue(data["modelo_usado"])

            js_resp = client.get("/static/js/agente_chat.js")
            self.assertEqual(js_resp.status_code, 200)


if __name__ == "__main__":
    unittest.main()
