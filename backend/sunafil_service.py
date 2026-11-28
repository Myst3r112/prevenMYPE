"""Cálculo determinista de multas SUNAFIL 2026, obligaciones MYPE y Pre-IPERC."""

from __future__ import annotations

import json
from collections import Counter
from typing import Iterable

from backend.config import TABLA_SUNAFIL_PATH, UIT_2026, UMBRAL_TRABAJADORES_COMITE
from backend.schemas import (
    DetalleMultaGravedad,
    FilaPreIPERC,
    GravedadSunafil,
    HallazgoEnriquecido,
    ObligacionesMYPE,
    SimulacionSunafil,
    TipoEmpresa,
    TramoTrabajadores,
)

_tabla_sunafil: dict | None = None

_MAPEO_TRAMO_ESCALA: dict[TipoEmpresa, dict[TramoTrabajadores, str]] = {
    "micro_remype": {
        "1-10": "10+",
        "11-19": "10+",
        "20-50": "10+",
        "51+": "10+",
    },
    "pequena_remype": {
        "1-10": "6-10",
        "11-19": "11-20",
        "20-50": "21-50",
        "51+": "51+",
    },
    "no_mype": {
        "1-10": "1-10",
        "11-19": "11-25",
        "20-50": "26-50",
        "51+": "51+",
    },
}

_REGISTROS_MICRO_3: list[str] = [
    "Registro de accidentes de trabajo, enfermedades ocupacionales e incidentes peligrosos",
    "Registro de exámenes médicos ocupacionales",
    "Registro de inspecciones internas de seguridad y salud en el trabajo",
]

_REGISTROS_PEQUENA_5: list[str] = _REGISTROS_MICRO_3 + [
    "Registro del seguimiento y evaluación del sistema de gestión de SST",
    "Registro de estadísticas de seguridad y salud en el trabajo",
]

_REGISTROS_GENERAL_8: list[str] = _REGISTROS_PEQUENA_5 + [
    "Registro de monitoreo de agentes físicos, químicos, biológicos, psicosociales y disergonómicos",
    "Registro de equipos de seguridad o emergencia",
    "Registro de inducción, capacitación, entrenamiento y simulacros de emergencia",
]


def _get_tabla() -> dict:
    global _tabla_sunafil
    if _tabla_sunafil is None:
        with TABLA_SUNAFIL_PATH.open("r", encoding="utf-8") as fh:
            _tabla_sunafil = json.load(fh)
    assert _tabla_sunafil is not None
    return _tabla_sunafil


def inicializar_sunafil() -> None:
    """Precarga la tabla de multas SUNAFIL 2026."""
    _get_tabla()


def calcular_exposicion_sunafil(
    tipo_empresa: TipoEmpresa,
    tramo_trabajadores: TramoTrabajadores,
    gravedades: Iterable[GravedadSunafil],
) -> SimulacionSunafil:
    """Calcula de forma 100% determinista la exposición en UIT y Soles (UIT 2026 = S/ 5,500)."""
    tabla = _get_tabla()
    uit_valor = int(tabla.get("uit_2026_soles", UIT_2026))
    factor_reduccion = float(
        tabla.get("reglas_reduccion", {}).get("subsanacion_temprana_factor", 0.3)
    )

    rango_escala = _MAPEO_TRAMO_ESCALA[tipo_empresa][tramo_trabajadores]
    escala = tabla["escalas_uit"][tipo_empresa][rango_escala]

    conteo = Counter(gravedades)
    desglose: list[DetalleMultaGravedad] = []
    total_uit = 0.0

    for grav in ("MUY_GRAVE", "GRAVE", "LEVE"):
        cantidad = int(conteo.get(grav, 0))
        if cantidad <= 0:
            continue
        uit_unit = float(escala[grav])
        uit_sub = round(uit_unit * cantidad, 4)
        soles_sub = round(uit_sub * uit_valor, 2)
        total_uit += uit_sub
        desglose.append(
            DetalleMultaGravedad(
                gravedad=grav,  # type: ignore[arg-type]
                cantidad_hallazgos=cantidad,
                uit_unitaria=uit_unit,
                uit_subtotal=uit_sub,
                soles_subtotal=soles_sub,
            )
        )

    total_uit = round(total_uit, 4)
    total_soles = round(total_uit * uit_valor, 2)
    monto_reducido = round(total_soles * factor_reduccion, 2)
    ahorro_estimado = round(total_soles - monto_reducido, 2)

    aplica_alerta = tipo_empresa == "no_mype" or conteo.get("MUY_GRAVE", 0) > 0
    alerta_texto = tabla.get("alerta_mortalidad") if aplica_alerta else None
    if tipo_empresa == "micro_remype" and tramo_trabajadores in {"11-19", "20-50", "51+"}:
        nota_tope = (
            "Nota: Desde la Ley N.° 30056 la microempresa se define por ventas anuales (hasta 150 UIT) "
            "sin límite de trabajadores; en SUNAFIL aplica la columna tope '10 y más' y, si tiene 20 o más "
            "trabajadores, corresponde Comité SST y RISST."
        )
        alerta_texto = f"{alerta_texto} {nota_tope}".strip() if alerta_texto else nota_tope
        aplica_alerta = True

    return SimulacionSunafil(
        tipo_empresa=tipo_empresa,
        tramo_trabajadores=tramo_trabajadores,
        rango_escala_aplicado=rango_escala,
        uit_2026_soles=uit_valor,
        total_uit=total_uit,
        total_soles=total_soles,
        factor_subsanacion_temprana=factor_reduccion,
        monto_reducido_soles=monto_reducido,
        ahorro_estimado_soles=ahorro_estimado,
        aplica_alerta_no_mype=aplica_alerta,
        alerta_no_mype=alerta_texto.strip() if alerta_texto else None,
        desglose=desglose,
    )


def generar_paquete_mype(
    tipo_empresa: TipoEmpresa,
    tramo_trabajadores: TramoTrabajadores,
    hallazgos: list[HallazgoEnriquecido],
) -> tuple[ObligacionesMYPE, list[FilaPreIPERC]]:
    """Determina obligaciones por umbral de 20 trabajadores y construye la tabla Pre-IPERC."""
    supera_20 = tramo_trabajadores in {"20-50", "51+"}

    if supera_20:
        organo = "Comité de Seguridad y Salud en el Trabajo (paritario)"
        requiere_risst = True
        nota_legal = (
            f"Con {UMBRAL_TRABAJADORES_COMITE} o más trabajadores es obligatorio conformar un "
            "Comité paritario de SST y aprobar un Reglamento Interno de SST (RISST)."
        )
    else:
        organo = "Supervisor de Seguridad y Salud en el Trabajo (elegido por los trabajadores)"
        requiere_risst = False
        nota_legal = (
            f"Con menos de {UMBRAL_TRABAJADORES_COMITE} trabajadores no es obligatorio tener Comité ni RISST; "
            "basta nombrar un Supervisor de SST entre los trabajadores."
        )

    if tipo_empresa == "micro_remype":
        registros = _REGISTROS_MICRO_3
        norma_reg = "R.M. N.° 085-2013-TR (Anexo 2 — Microempresa)"
    elif tipo_empresa == "pequena_remype":
        registros = _REGISTROS_PEQUENA_5
        norma_reg = "R.M. N.° 085-2013-TR (Anexo 3 — Pequeña Empresa)"
    else:
        registros = _REGISTROS_GENERAL_8
        norma_reg = "D.S. N.° 005-2012-TR (Art. 33 — Régimen General)"

    obligaciones = ObligacionesMYPE(
        umbral_20_trabajadores_superado=supera_20,
        organo_sst_requerido=organo,
        requiere_risst=requiere_risst,
        registros_obligatorios_cantidad=len(registros),
        registros_obligatorios_detalle=registros,
        norma_registros=norma_reg,
        nota_legal=nota_legal,
    )

    pre_iperc: list[FilaPreIPERC] = []
    for h in hallazgos:
        norma_ref = (
            f"{h.citas_legales[0].norma} ({h.citas_legales[0].articulo})"
            if h.citas_legales
            else "Ley N.° 29783 (Principio de Prevención)"
        )
        pre_iperc.append(
            FilaPreIPERC(
                id_hallazgo=h.id_hallazgo,
                peligro_identificado=h.titulo,
                riesgo_asociado=h.descripcion_simple,
                nivel_riesgo_sunafil=h.gravedad_sunafil,
                medida_control_propuesta=h.accion_correctiva,
                costo_estimado_tier=h.costo_estimado_tier,
                norma_referencia=norma_ref,
            )
        )

    return obligaciones, pre_iperc


def estado_servicio() -> dict[str, object]:
    """Devuelve estado de la tabla SUNAFIL para /api/health."""
    tabla = _get_tabla()
    return {
        "ok": True,
        "uit_2026_soles": int(tabla.get("uit_2026_soles", UIT_2026)),
        "regimenes_disponibles": list(tabla.get("escalas_uit", {}).keys()),
    }
