"""Pruebas unitarias para /api/analizar-evidencia, Ley 30056, RAG rápido y GEMINI_VIGIA_MODEL."""

from __future__ import annotations

import io
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

from backend import config, rag_service, sunafil_service
from backend.main import app
from backend.schemas import HallazgoGemini, RespuestaVisualGemini


def _crear_jpeg_prueba() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), color=(180, 90, 40)).save(buf, format="JPEG")
    return buf.getvalue()


class TestEvidenciaYOptimizacion(unittest.TestCase):
    def test_config_tiene_gemini_vigia_model(self) -> None:
        self.assertTrue(config.GEMINI_VIGIA_MODEL)
        self.assertIsInstance(config.GEMINI_VIGIA_MODEL, str)

    def test_nota_legal_ley_30056_micro_remype(self) -> None:
        sim = sunafil_service.calcular_exposicion_sunafil(
            tipo_empresa="micro_remype",
            tramo_trabajadores="20-50",
            gravedades=["GRAVE"],
        )
        self.assertTrue(sim.aplica_alerta_no_mype)
        self.assertIsNotNone(sim.alerta_no_mype)
        assert sim.alerta_no_mype is not None
        self.assertIn("Ley N.° 30056", sim.alerta_no_mype)
        self.assertIn("150 UIT", sim.alerta_no_mype)
        self.assertIn("Comité SST y RISST", sim.alerta_no_mype)

    def test_rag_modo_rapido_en_ram_sin_red(self) -> None:
        with patch("backend.rag_service.genai.Client") as mock_client:
            lote = rag_service.buscar_normativa_lote(
                [("tablero electrico abierto sin tapa", "Eléctrico")],
                top_k=2,
                modo_rapido=True,
            )
            mock_client.assert_not_called()
            self.assertEqual(len(lote), 1)
            self.assertGreaterEqual(len(lote[0]), 1)
            self.assertTrue(lote[0][0].norma)

    def test_endpoint_analizar_evidencia_foto_mas_audio_y_rol(self) -> None:
        mock_resp = RespuestaVisualGemini(
            calidad_imagen="OK",
            mensaje_calidad="Imagen nítida del local.",
            resumen_espacio="Taller revisado con apoyo de audio descriptivo.",
            hallazgos=[
                HallazgoGemini(
                    titulo="Tablero eléctrico sin tapa",
                    descripcion_simple="Cables expuestos en tablero principal.",
                    accion_correctiva="Colocar tapa aislante y señalizar riesgo eléctrico.",
                    categoria_sst="Eléctrico",
                    gravedad_sunafil="MUY_GRAVE",
                    costo_estimado_tier="BAJO_MENOR_150",
                    tipo_evidencia="VISUAL_DIRECTA",
                    nivel_certeza="CONFIRMADO_VISUAL",
                    box_2d=[100, 120, 420, 460],
                ),
                HallazgoGemini(
                    titulo="Olor fuerte a solventes reportado en audio",
                    descripcion_simple="El encargado indica acumulación de vapores al pintar.",
                    accion_correctiva="Abrir ventilación cruzada y usar respirador con filtro.",
                    categoria_sst="Químico",
                    gravedad_sunafil="GRAVE",
                    costo_estimado_tier="CERO_INMEDIATO",
                    tipo_evidencia="CONTEXTO_VOZ_O_TEXTO",
                    nivel_certeza="DECLARADO_POR_USUARIO",
                    box_2d=None,
                ),
            ],
        )

        with (
            patch(
                "backend.main.analizar_evidencia_sst",
                return_value=(mock_resp, "gemini-4-hydrogen"),
            ) as mock_fn,
            TestClient(app) as client,
        ):
            resp = client.post(
                "/api/analizar-evidencia",
                files={
                    "evidencia": ("taller.jpg", _crear_jpeg_prueba(), "image/jpeg"),
                    "audio": ("explicacion.webm", b"OggS-fake-audio-bytes", "audio/webm"),
                },
                data={
                    "rubro_ui": "taller_mecanico",
                    "region": "LIMA",
                    "tipo_empresa": "micro_remype",
                    "tramo_trabajadores": "1-10",
                    "rol_usuario": "supervisor_sst",
                },
            )
            self.assertEqual(resp.status_code, 200, resp.text)
            data = resp.json()
            self.assertEqual(data["perfil"]["rol_usuario"], "supervisor_sst")
            self.assertEqual(len(data["hallazgos"]), 2)
            self.assertEqual(data["hallazgos"][0]["box_2d"], [100, 120, 420, 460])
            self.assertEqual(data["hallazgos"][1]["nivel_certeza"], "DECLARADO_POR_USUARIO")
            self.assertIsNone(data["hallazgos"][1]["box_2d"])
            kwargs = mock_fn.call_args.kwargs
            self.assertFalse(kwargs["es_video"])
            self.assertIsNotNone(kwargs["audio_bytes"])

    def test_endpoint_analizar_evidencia_video_con_timestamp_segundos(self) -> None:
        mock_resp = RespuestaVisualGemini(
            calidad_imagen="OK",
            mensaje_calidad="Video recorrido legible.",
            resumen_espacio="Cocina comercial revisada en video.",
            hallazgos=[
                HallazgoGemini(
                    titulo="Piso con grasa cerca de la freidora",
                    descripcion_simple="Superficie resbalosa junto a zona caliente.",
                    accion_correctiva="Limpiar de inmediato y colocar tapete antideslizante.",
                    categoria_sst="Locativo",
                    gravedad_sunafil="GRAVE",
                    costo_estimado_tier="CERO_INMEDIATO",
                    tipo_evidencia="VISUAL_DIRECTA",
                    nivel_certeza="CONFIRMADO_VISUAL",
                    box_2d=None,
                    timestamp_segundos=7,
                ),
            ],
        )

        with (
            patch(
                "backend.main.analizar_evidencia_sst",
                return_value=(mock_resp, "gemini-4-hydrogen"),
            ) as mock_fn,
            TestClient(app) as client,
        ):
            resp = client.post(
                "/api/analizar-evidencia",
                files={
                    "evidencia": ("recorrido.mp4", b"\x00\x00\x00\x18ftypmp42", "video/mp4"),
                },
                data={
                    "rubro_ui": "cocina_restaurante",
                    "region": "AREQUIPA",
                    "tipo_empresa": "pequena_remype",
                    "tramo_trabajadores": "11-19",
                    "rol_usuario": "dueno_mype",
                },
            )
            self.assertEqual(resp.status_code, 200, resp.text)
            data = resp.json()
            self.assertEqual(len(data["hallazgos"]), 1)
            self.assertEqual(data["hallazgos"][0]["timestamp_segundos"], 7)
            kwargs = mock_fn.call_args.kwargs
            self.assertTrue(kwargs["es_video"])


if __name__ == "__main__":
    unittest.main()
