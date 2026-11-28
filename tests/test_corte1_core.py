"""Pruebas unitarias del Corte 1 (mtpe_service, sunafil_service, rag_service y reglas HCI)."""

from __future__ import annotations

import asyncio
import io
import json
import unittest
from unittest.mock import patch

import numpy as np
from fastapi import UploadFile
from PIL import Image

from backend import main, mtpe_service, rag_service, sunafil_service
from backend.config import BASE_NORMATIVA_PATH, RAG_INDEX_PATH, UIT_2026
from backend.schemas import HallazgoGemini, RespuestaVisualGemini


class TestCorte1Core(unittest.TestCase):
    """Valida los servicios deterministas del Backend Núcleo sin consumir API externa."""

    @classmethod
    def setUpClass(cls) -> None:
        mtpe_service.inicializar_mtpe()
        sunafil_service.inicializar_sunafil()
        rag_service.inicializar_rag()

    def test_mtpe_real_columns_and_counts(self) -> None:
        estado = mtpe_service.estado_servicio()
        self.assertTrue(estado["ok"])
        self.assertEqual(estado["accidentes_mortales_filas"], 2172)
        self.assertEqual(estado["enfermedades_ocupacionales_filas"], 1246)
        self.assertEqual(
            estado["accidentes_mortales_columnas"],
            [
                "FECHA_CORTE",
                "ANIOS",
                "MES",
                "ACTIVIDAD_ECONÓMICA",
                "REGIÓN",
                "SEXO",
                "V_DESCATOCU",
                "V_DESFORMA",
                "V_DESAGENTE",
            ],
        )
        self.assertEqual(
            estado["enfermedades_ocupacionales_columnas"],
            [
                "FECHA_CORTE",
                "ANIOS",
                "MES",
                "ACTIVIDAD_ECONÓMICA",
                "REGIÓN",
                "SEXO",
                "CATEGORÍA_OCUPACIONAL",
                "TIPO_DE_ENFERMEDAD",
                "MES_HOSPITALIZACIÓN",
                "ANIOS_HOSPITALIZACIÓN",
            ],
        )

    def test_mtpe_queries_and_regional_fallback(self) -> None:
        res_const = mtpe_service.consultar_siniestralidad_mtpe("construccion", "LIMA")
        self.assertGreater(res_const.total_accidentes_mortales, 0)
        self.assertTrue(res_const.top_causas_accidentes)
        self.assertTrue(res_const.top_agentes_causantes)
        self.assertIn("LIMA", res_const.regiones_disponibles)

        res_taller = mtpe_service.consultar_siniestralidad_mtpe("taller_mecanico", "AREQUIPA")
        self.assertGreater(res_taller.total_accidentes_mortales, 0)

        res_fallback = mtpe_service.consultar_siniestralidad_mtpe("cocina_restaurante", "TUMBES")
        self.assertGreater(res_fallback.total_accidentes_mortales, 0)
        self.assertIn("Nacional", res_fallback.alcance_filtro)

    def test_sunafil_uit_2026_and_30_percent_reduction(self) -> None:
        self.assertEqual(UIT_2026, 5500)
        sim = sunafil_service.calcular_exposicion_sunafil(
            tipo_empresa="micro_remype",
            tramo_trabajadores="1-10",
            gravedades=["MUY_GRAVE", "GRAVE"],
        )
        # micro_remype + 1-10 mapea a "10+": MUY_GRAVE=0.68 UIT, GRAVE=0.45 UIT => 1.13 UIT
        self.assertEqual(sim.rango_escala_aplicado, "10+")
        self.assertEqual(sim.uit_2026_soles, 5500)
        self.assertAlmostEqual(sim.total_uit, 1.13, places=4)
        self.assertAlmostEqual(sim.total_soles, 6215.0, places=2)
        self.assertAlmostEqual(sim.monto_reducido_soles, 1864.5, places=2)
        self.assertAlmostEqual(sim.ahorro_estimado_soles, 4350.5, places=2)
        self.assertTrue(sim.aplica_alerta_no_mype)

    def test_umbral_20_trabajadores_and_registros_mype(self) -> None:
        ob_19, _ = sunafil_service.generar_paquete_mype("micro_remype", "11-19", [])
        self.assertFalse(ob_19.umbral_20_trabajadores_superado)
        self.assertFalse(ob_19.requiere_risst)
        self.assertIn("Supervisor", ob_19.organo_sst_requerido)
        self.assertEqual(ob_19.registros_obligatorios_cantidad, 3)

        ob_20, _ = sunafil_service.generar_paquete_mype("pequena_remype", "20-50", [])
        self.assertTrue(ob_20.umbral_20_trabajadores_superado)
        self.assertTrue(ob_20.requiere_risst)
        self.assertIn("Comité", ob_20.organo_sst_requerido)
        self.assertEqual(ob_20.registros_obligatorios_cantidad, 5)

    def test_rag_npz_and_deterministic_fallback(self) -> None:
        self.assertTrue(RAG_INDEX_PATH.exists())
        npz = np.load(RAG_INDEX_PATH, allow_pickle=False)
        self.assertEqual(npz["embeddings"].shape, (15, 3072))

        with BASE_NORMATIVA_PATH.open("r", encoding="utf-8") as fh:
            ids_validos = {item["id"] for item in json.load(fh)}
        self.assertEqual(len(ids_validos), 15)

        with patch("backend.rag_service.is_gemini_configured", return_value=False):
            citas = rag_service.buscar_normativa(
                query="tablero eléctrico abierto sin tapa ni llave diferencial",
                top_k=2,
                categoria_sst="Eléctrico",
            )
        self.assertEqual(len(citas), 2)
        self.assertTrue(all(c.id in ids_validos for c in citas))

    def test_box_2d_validator_and_severity_cost_sorting_and_insuficiente(self) -> None:
        h_malo = HallazgoGemini(
            titulo="Caja inválida",
            descripcion_simple="Coordenadas invertidas deben limpiarse.",
            accion_correctiva="Corregir captura.",
            categoria_sst="Locativo",
            gravedad_sunafil="LEVE",
            costo_estimado_tier="CERO_INMEDIATO",
            box_2d=[500, 100, 200, 400],
        )
        self.assertIsNone(h_malo.box_2d)

        buf = io.BytesIO()
        Image.new("RGB", (64, 64), color=(120, 120, 120)).save(buf, format="JPEG")
        img_bytes = buf.getvalue()

        mock_ok = RespuestaVisualGemini(
            calidad_imagen="OK",
            mensaje_calidad="Foto clara del taller.",
            resumen_espacio="Espacio operativo con tablero y pasillo.",
            hallazgos=[
                HallazgoGemini(
                    titulo="Cables sueltos en pasillo",
                    descripcion_simple="Cables en el suelo donde caminan.",
                    accion_correctiva="Ordenar y sujetar cables.",
                    categoria_sst="Locativo",
                    gravedad_sunafil="LEVE",
                    costo_estimado_tier="CERO_INMEDIATO",
                    box_2d=[700, 100, 900, 500],
                ),
                HallazgoGemini(
                    titulo="Falta extintor PQS vigente",
                    descripcion_simple="No se ve extintor cerca de zona de corte.",
                    accion_correctiva="Instalar extintor PQS de 6 kg.",
                    categoria_sst="Incendio",
                    gravedad_sunafil="GRAVE",
                    costo_estimado_tier="MEDIO_150_600",
                    box_2d=None,
                ),
                HallazgoGemini(
                    titulo="Cables pelados energizados",
                    descripcion_simple="Conductor expuesto junto a mesa metálica.",
                    accion_correctiva="Cortar corriente y cambiar cable.",
                    categoria_sst="Eléctrico",
                    gravedad_sunafil="MUY_GRAVE",
                    costo_estimado_tier="BAJO_MENOR_150",
                    box_2d=[100, 200, 350, 450],
                ),
                HallazgoGemini(
                    titulo="Pasillo bloqueado con cajas",
                    descripcion_simple="Cajas tapan la puerta de salida.",
                    accion_correctiva="Retirar cajas del paso ahora mismo.",
                    categoria_sst="Locativo",
                    gravedad_sunafil="GRAVE",
                    costo_estimado_tier="CERO_INMEDIATO",
                    box_2d=[200, 600, 800, 950],
                ),
            ],
        )

        upload_ok = UploadFile(
            file=io.BytesIO(img_bytes),
            filename="taller.jpg",
            headers={"content-type": "image/jpeg"},
        )
        with patch("backend.main.analizar_imagen_sst", return_value=(mock_ok, "gemini-4-hydrogen")):
            reporte = asyncio.run(
                main.analizar_visual(
                    imagen=upload_ok,
                    rubro_ui="taller_mecanico",
                    region="LIMA",
                    tipo_empresa="micro_remype",
                    tramo_trabajadores="1-10",
                )
            )

        self.assertEqual(
            [h.titulo for h in reporte.hallazgos],
            [
                "Cables pelados energizados",       # MUY_GRAVE + BAJO_MENOR_150
                "Pasillo bloqueado con cajas",      # GRAVE + CERO_INMEDIATO
                "Falta extintor PQS vigente",       # GRAVE + MEDIO_150_600
                "Cables sueltos en pasillo",        # LEVE + CERO_INMEDIATO
            ],
        )
        self.assertEqual(len(reporte.pre_iperc), 4)
        self.assertIn("NO puede medir", reporte.aviso_limites)

        # Caso calidad_imagen == INSUFICIENTE: suprime hallazgos y box_2d
        mock_bad = RespuestaVisualGemini(
            calidad_imagen="INSUFICIENTE",
            mensaje_calidad="Foto muy oscura.",
            resumen_espacio="No se distingue el área.",
            hallazgos=[mock_ok.hallazgos[2]],
        )
        upload_bad = UploadFile(
            file=io.BytesIO(img_bytes),
            filename="oscura.jpg",
            headers={"content-type": "image/jpeg"},
        )
        with patch("backend.main.analizar_imagen_sst", return_value=(mock_bad, "gemini-4-hydrogen")):
            reporte_bad = asyncio.run(
                main.analizar_visual(
                    imagen=upload_bad,
                    rubro_ui="taller_mecanico",
                    region="LIMA",
                    tipo_empresa="micro_remype",
                    tramo_trabajadores="1-10",
                )
            )
        self.assertEqual(reporte_bad.calidad_imagen, "INSUFICIENTE")
        self.assertEqual(reporte_bad.hallazgos, [])
        self.assertEqual(reporte_bad.simulacion_sunafil.total_soles, 0.0)


if __name__ == "__main__":
    unittest.main()
