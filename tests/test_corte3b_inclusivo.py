"""Pruebas del Corte 3B (Voz Guiada, Entrevista Rápida MTPE y helper compartido)."""

from __future__ import annotations

import asyncio
import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import main, mtpe_service
from backend.schemas import HallazgoGemini, PerfilMYPE, RespuestaVisualGemini


class TestCorte3BInclusivo(unittest.TestCase):
    """Valida los carriles inclusivos y la reutilización de _construir_reporte_auditoria."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.client = TestClient(main.app)

    def test_preguntas_entrevista_mtpe_y_asset_inclusivo(self) -> None:
        asset = self.client.get("/static/js/inclusivo_ui.js")
        self.assertEqual(asset.status_code, 200)

        resp = self.client.get("/api/entrevista-mtpe/preguntas?rubro_ui=carpinteria&region=LIMA")
        self.assertEqual(resp.status_code, 200)
        preguntas = resp.json()
        self.assertEqual(len(preguntas), 5)
        self.assertEqual(preguntas[0]["id_pregunta"], "P-01")
        self.assertIn("MTPE", preguntas[3]["causa_mtpe_relacionada"])
        self.assertIn("MTPE", preguntas[4]["causa_mtpe_relacionada"])

    def test_helper_compartido_construir_reporte(self) -> None:
        perfil = PerfilMYPE(
            rubro_ui="carpinteria",
            region="LIMA",
            tipo_empresa="micro_remype",
            tramo_trabajadores="1-10",
        )
        resumen = mtpe_service.consultar_siniestralidad_mtpe("carpinteria", "LIMA")
        resp_gemini = RespuestaVisualGemini(
            calidad_imagen="OK",
            mensaje_calidad="Audio comprensible.",
            resumen_espacio="Carpintería reportada por voz sin extractor de polvo.",
            hallazgos=[
                HallazgoGemini(
                    titulo="Polvo fino de madera sin extracción",
                    descripcion_simple="Aserrín en suspensión al lijar.",
                    accion_correctiva="Usar mascarilla P100 y ventilar.",
                    categoria_sst="Químico",
                    gravedad_sunafil="GRAVE",
                    costo_estimado_tier="BAJO_MENOR_150",
                    tipo_evidencia="CONTEXTO_VOZ_O_TEXTO",
                    nivel_certeza="DECLARADO_POR_USUARIO",
                    box_2d=None,
                )
            ],
        )
        reporte = asyncio.run(
            main._construir_reporte_auditoria(
                perfil=perfil,
                respuesta_gemini=resp_gemini,
                resumen_mtpe=resumen,
                modelo_usado="gemini-4-hydrogen",
                origen="voz",
                t_gemini=0.5,
                t_total_inicio=time.perf_counter(),
            )
        )
        self.assertEqual(reporte.calidad_imagen, "OK")
        self.assertEqual(len(reporte.hallazgos), 1)
        self.assertIsNone(reporte.hallazgos[0].box_2d)
        self.assertEqual(reporte.hallazgos[0].nivel_certeza, "DECLARADO_POR_USUARIO")
        self.assertEqual(len(reporte.pre_iperc), 1)

    def test_endpoints_voz_y_evaluar_entrevista(self) -> None:
        mock_gemini = RespuestaVisualGemini(
            calidad_imagen="OK",
            mensaje_calidad="Evaluación completada.",
            resumen_espacio="Taller con brechas declaradas.",
            hallazgos=[
                HallazgoGemini(
                    titulo="Falta protector auditivo en área de corte",
                    descripcion_simple="Exposición diaria a ruido alto sin orejeras.",
                    accion_correctiva="Entregar orejeras certificadas.",
                    categoria_sst="EPP",
                    gravedad_sunafil="GRAVE",
                    costo_estimado_tier="BAJO_MENOR_150",
                    tipo_evidencia="CONTEXTO_VOZ_O_TEXTO",
                    nivel_certeza="DECLARADO_POR_USUARIO",
                    box_2d=None,
                )
            ],
        )

        with patch("backend.main.evaluar_entrevista_sst", return_value=(mock_gemini, "gemini-4-hydrogen")):
            eval_resp = self.client.post(
                "/api/entrevista-mtpe/evaluar",
                json={
                    "perfil": {
                        "rubro_ui": "carpinteria",
                        "region": "LIMA",
                        "tipo_empresa": "micro_remype",
                        "tramo_trabajadores": "1-10",
                    },
                    "respuestas": [
                        {
                            "id_pregunta": "P-01",
                            "pregunta": "¿Usan protectores de oídos al cortar?",
                            "respuesta": "NO",
                        }
                    ],
                },
            )
        self.assertEqual(eval_resp.status_code, 200)
        self.assertEqual(eval_resp.json()["hallazgos"][0]["nivel_certeza"], "DECLARADO_POR_USUARIO")

        with patch("backend.main.analizar_audio_sst", return_value=(mock_gemini, "gemini-4-hydrogen")):
            voz_resp = self.client.post(
                "/api/analizar-voz",
                data={
                    "rubro_ui": "carpinteria",
                    "region": "LIMA",
                    "tipo_empresa": "micro_remype",
                    "tramo_trabajadores": "1-10",
                },
                files={"audio": ("nota.webm", b"WEBM_FAKE_BYTES", "audio/webm")},
            )
        self.assertEqual(voz_resp.status_code, 200)
        self.assertIsNone(voz_resp.json()["hallazgos"][0]["box_2d"])


if __name__ == "__main__":
    unittest.main()
