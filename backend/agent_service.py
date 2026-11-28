"""Agente Prevencionista SST autónomo con Function Calling nativo (google-genai, Zero-PII en RAM)."""

import logging
import time

from google import genai
from google.genai import errors as genai_errors
from google.genai import types

from backend import mtpe_service, rag_service, sunafil_service
from backend.config import (
    GEMINI_FALLBACK_MODELS,
    GEMINI_MODEL,
    GEMINI_TIMEOUT_SECONDS,
    RUBROS_UI,
    get_gemini_api_keys,
    is_gemini_configured,
)
from backend.gemini_service import (
    GeminiAuthError,
    GeminiNotConfiguredError,
    GeminiQuotaError,
    GeminiServiceError,
    GeminiTimeoutError,
    GeminiUnavailableError,
    _agotados_hoy,
    _clasificar_error_api,
    _sanitizar_falsa_seguridad,
)
from backend.schemas import (
    CitaLegal,
    PerfilMYPE,
    RespuestaConsultaAgente,
    SolicitudConsultaAgente,
)

logger = logging.getLogger(__name__)

_RUBROS_VALIDOS = set(RUBROS_UI.keys())
_TIPOS_EMPRESA_VALIDOS = {"micro_remype", "pequena_remype", "no_mype"}
_TRAMOS_VALIDOS = {"1-10", "11-19", "20-50", "51+"}
_GRAVEDADES_VALIDAS = {"MUY_GRAVE", "GRAVE", "LEVE"}


def herramienta_consultar_mtpe(rubro_ui: str, region: str) -> dict:
    """Consulta estadísticas históricas reales del MTPE (2012-2024) sobre accidentes mortales y enfermedades ocupacionales.

    Args:
        rubro_ui: Código del rubro del negocio (taller_mecanico, carpinteria, cocina_restaurante, bodega_almacen, construccion, otro).
        region: Región del Perú en mayúsculas (ejemplo: LIMA, AREQUIPA, CUSCO).

    Returns:
        Resumen determinista del MTPE con totales y top de causas, agentes y enfermedades.
    """
    rubro_ok = rubro_ui if rubro_ui in _RUBROS_VALIDOS else "otro"
    region_ok = (region or "LIMA").strip().upper() or "LIMA"
    resumen = mtpe_service.consultar_siniestralidad_mtpe(rubro_ok, region_ok)
    return resumen.model_dump()


def herramienta_buscar_ley_sst(consulta: str, categoria_sst: str = "") -> dict:
    """Busca artículos legales verificados de SST del Perú (Ley 29783, D.S. 005-2012-TR, R.M. 085-2013-TR, D.S. 019-2006-TR).

    Args:
        consulta: Tema o peligro a consultar en la normativa peruana de seguridad y salud en el trabajo.
        categoria_sst: Categoría SST opcional (Electrico, Locativo, Incendio, Mecanico, EPP, Ergonomia, Gestion).

    Returns:
        Lista de artículos legales verificados con norma, artículo, tema y texto resumido.
    """
    cat = (categoria_sst or "").strip() or None
    citas = rag_service.buscar_normativa(consulta, top_k=3, categoria_sst=cat)
    return {
        "total_citas": len(citas),
        "citas": [c.model_dump() for c in citas],
    }


def herramienta_calcular_multa_sunafil(
    tipo_empresa: str,
    tramo_trabajadores: str,
    gravedades: list[str],
) -> dict:
    """Calcula de forma determinista la exposición económica en multas SUNAFIL 2026 (UIT = S/ 5,500) y el ahorro por subsanación temprana al 30%.

    Args:
        tipo_empresa: Régimen de la empresa (micro_remype, pequena_remype, no_mype).
        tramo_trabajadores: Tramo de cantidad de trabajadores (1-10, 11-19, 20-50, 51+).
        gravedades: Lista de niveles de gravedad detectados o estimados (MUY_GRAVE, GRAVE, LEVE).

    Returns:
        Simulación determinista con total en UIT, total en Soles, monto reducido al 30% y ahorro estimado.
    """
    tipo_ok = tipo_empresa if tipo_empresa in _TIPOS_EMPRESA_VALIDOS else "micro_remype"
    tramo_ok = tramo_trabajadores if tramo_trabajadores in _TRAMOS_VALIDOS else "1-10"
    gravs_ok = [g.upper() for g in (gravedades or []) if isinstance(g, str) and g.upper() in _GRAVEDADES_VALIDAS]
    if not gravs_ok:
        gravs_ok = ["GRAVE"]
    sim = sunafil_service.calcular_exposicion_sunafil(
        tipo_empresa=tipo_ok,  # type: ignore[arg-type]
        tramo_trabajadores=tramo_ok,  # type: ignore[arg-type]
        gravedades=gravs_ok,  # type: ignore[arg-type]
    )
    return sim.model_dump()


def herramienta_obligaciones_mype(tipo_empresa: str, tramo_trabajadores: str) -> dict:
    """Determina las obligaciones formales SST de la MYPE según el umbral de 20 trabajadores y REMYPE.

    Args:
        tipo_empresa: Régimen de la empresa (micro_remype, pequena_remype, no_mype).
        tramo_trabajadores: Tramo de cantidad de trabajadores (1-10, 11-19, 20-50, 51+).

    Returns:
        Detalle determinista sobre Supervisor vs. Comité paritario, RISST y registros obligatorios R.M. 085-2013-TR.
    """
    tipo_ok = tipo_empresa if tipo_empresa in _TIPOS_EMPRESA_VALIDOS else "micro_remype"
    tramo_ok = tramo_trabajadores if tramo_trabajadores in _TRAMOS_VALIDOS else "1-10"
    obligaciones, _ = sunafil_service.generar_paquete_mype(
        tipo_empresa=tipo_ok,  # type: ignore[arg-type]
        tramo_trabajadores=tramo_ok,  # type: ignore[arg-type]
        hallazgos=[],
    )
    return obligaciones.model_dump()


_ETIQUETAS_TIPO_EMPRESA: dict[str, str] = {
    "micro_remype": "Microempresa REMYPE",
    "pequena_remype": "Pequeña empresa REMYPE",
    "no_mype": "Régimen general / No MYPE",
}


def _construir_system_prompt_agente(perfil: PerfilMYPE, contexto_hallazgos: list[str]) -> str:
    rubro_cfg = RUBROS_UI.get(perfil.rubro_ui, RUBROS_UI["otro"])
    regimen_legible = _ETIQUETAS_TIPO_EMPRESA.get(perfil.tipo_empresa, perfil.tipo_empresa)
    hallazgos_txt = (
        "\n".join(f"- {h}" for h in contexto_hallazgos[:12])
        if contexto_hallazgos
        else "- Aún no hay hallazgos activos reportados en cámara o foto en esta sesión."
    )
    return (
        "Eres el Agente Prevencionista SST de PrevénMYPE, un prevencionista peruano práctico, cercano y directo "
        "que acompaña en primera persona a dueños y encargados de micro y pequeñas empresas del Perú.\n\n"
        f"PERFIL ACTUAL DEL NEGOCIO:\n"
        f"- Rubro: {rubro_cfg['etiqueta']} (código: {perfil.rubro_ui})\n"
        f"- Región: {perfil.region}\n"
        f"- Régimen empresa: {regimen_legible} (para herramientas usar código: {perfil.tipo_empresa})\n"
        f"- Tramo de trabajadores: {perfil.tramo_trabajadores}\n\n"
        f"RIESGOS ACTIVOS EN CÁMARA O ÚLTIMO REPORTE DE ESTA SESIÓN:\n"
        f"{hallazgos_txt}\n\n"
        "HERRAMIENTAS DISPONIBLES (ÚSALAS DE FORMA AUTÓNOMA ANTES DE RESPONDER):\n"
        "- Usa herramienta_consultar_mtpe cuando te pregunten por accidentes frecuentes, estadísticas o peligros del rubro/región.\n"
        "- Usa herramienta_buscar_ley_sst cuando necesites citar artículos exactos de la Ley 29783, D.S. 005-2012-TR, R.M. 085-2013-TR o D.S. 019-2006-TR.\n"
        "- Usa herramienta_calcular_multa_sunafil cuando pregunten por montos de multas, UIT 2026 o cuánto ahorran subsanando a tiempo.\n"
        "- Usa herramienta_obligaciones_mype cuando pregunten si les toca Supervisor o Comité paritario, RISST o qué registros llevar.\n\n"
        "REGLAS ESTRICTAS DE RESPUESTA:\n"
        "1. Habla siempre en primera persona como prevencionista cercano y práctico (ej. 'Te recomiendo empezar hoy por...').\n"
        "2. Usa español cotidiano del Perú. Si mencionas una sigla (SST, IPERC, RISST, EPP, UIT), explícala en 4-6 palabras.\n"
        "3. Prioriza primero acciones concretas de costo cero (orden, despeje, señalización básica, desconexión segura).\n"
        "4. NUNCA uses la palabra 'Cumples' ni prometas que el negocio pasará una inspección sin multas.\n"
        "5. Recuerda brevemente que esta es una guía preventiva asistida por IA y no reemplaza una inspección oficial ni un certificado ITSE.\n"
        "6. Procesamiento Zero-PII en RAM: nunca pidas RUC, DNI, nombres personales ni direcciones exactas.\n"
        "7. Responde de forma concisa y accionable (máximo 3 párrafos cortos o viñetas claras)."
    )


def _construir_contents_conversacion(solicitud: SolicitudConsultaAgente) -> list[types.Content]:
    contents: list[types.Content] = []
    for turno in solicitud.historial[-10:]:
        role = "user" if turno.rol == "usuario" else "model"
        contents.append(
            types.Content(
                role=role,
                parts=[types.Part.from_text(text=turno.texto.strip())],
            )
        )
    contents.append(
        types.Content(
            role="user",
            parts=[types.Part.from_text(text=solicitud.pregunta.strip())],
        )
    )
    return contents


def consultar_agente_prevencionista(
    solicitud: SolicitudConsultaAgente,
    model_name: str | None = None,
) -> RespuestaConsultaAgente:
    """Ejecuta el Agente Prevencionista con Function Calling nativo y rotación/fallback de Gemini."""
    api_keys = get_gemini_api_keys()
    if not api_keys or not is_gemini_configured():
        raise GeminiNotConfiguredError(
            "GEMINI_API_KEY no está configurada en .env o tiene el valor de ejemplo."
        )

    herramientas_usadas: list[str] = []
    citas_por_id: dict[str, CitaLegal] = {}

    def _registrar_uso(nombre: str) -> None:
        if nombre not in herramientas_usadas:
            herramientas_usadas.append(nombre)

    def tool_consultar_mtpe(rubro_ui: str, region: str) -> dict:
        """Consulta estadísticas históricas reales del MTPE (2012-2024) sobre accidentes mortales y enfermedades ocupacionales."""
        _registrar_uso("herramienta_consultar_mtpe")
        return herramienta_consultar_mtpe(rubro_ui, region)

    def tool_buscar_ley_sst(consulta: str, categoria_sst: str = "") -> dict:
        """Busca artículos legales verificados de SST del Perú (Ley 29783, D.S. 005-2012-TR, R.M. 085-2013-TR, D.S. 019-2006-TR)."""
        _registrar_uso("herramienta_buscar_ley_sst")
        res = herramienta_buscar_ley_sst(consulta, categoria_sst)
        for c_dict in res.get("citas", []):
            cita = CitaLegal.model_validate(c_dict)
            if cita.id not in citas_por_id:
                citas_por_id[cita.id] = cita
        return res

    def tool_calcular_multa_sunafil(
        tipo_empresa: str,
        tramo_trabajadores: str,
        gravedades: list[str],
    ) -> dict:
        """Calcula de forma determinista la exposición económica en multas SUNAFIL 2026 (UIT = S/ 5,500) y el ahorro por subsanación al 30%."""
        _registrar_uso("herramienta_calcular_multa_sunafil")
        return herramienta_calcular_multa_sunafil(tipo_empresa, tramo_trabajadores, gravedades)

    def tool_obligaciones_mype(tipo_empresa: str, tramo_trabajadores: str) -> dict:
        """Determina las obligaciones formales SST de la MYPE según umbral de 20 trabajadores y REMYPE (Supervisor vs. Comité, RISST y registros)."""
        _registrar_uso("herramienta_obligaciones_mype")
        return herramienta_obligaciones_mype(tipo_empresa, tramo_trabajadores)

    tool_consultar_mtpe.__name__ = "herramienta_consultar_mtpe"
    tool_buscar_ley_sst.__name__ = "herramienta_buscar_ley_sst"
    tool_calcular_multa_sunafil.__name__ = "herramienta_calcular_multa_sunafil"
    tool_obligaciones_mype.__name__ = "herramienta_obligaciones_mype"

    system_prompt = _construir_system_prompt_agente(solicitud.perfil, solicitud.contexto_hallazgos)
    contents = _construir_contents_conversacion(solicitud)

    config = types.GenerateContentConfig(
        system_instruction=system_prompt,
        tools=[
            tool_consultar_mtpe,
            tool_buscar_ley_sst,
            tool_calcular_multa_sunafil,
            tool_obligaciones_mype,
        ],
        temperature=0.3,
    )

    modelo_principal = (model_name or GEMINI_MODEL).strip()
    modelos_candidatos: list[str] = [modelo_principal]
    for fb in GEMINI_FALLBACK_MODELS:
        if fb and fb not in modelos_candidatos:
            modelos_candidatos.append(fb)

    t_inicio = time.perf_counter()
    response = None
    modelo_usado = modelo_principal
    vio_429 = False
    vio_503 = False
    pares_probados = 0

    for api_key in api_keys:
        client = genai.Client(
            api_key=api_key,
            http_options=types.HttpOptions(timeout=GEMINI_TIMEOUT_SECONDS * 1000),
        )
        for candidato in modelos_candidatos:
            par = (api_key, candidato)
            if par in _agotados_hoy:
                vio_429 = True
                continue

            pares_probados += 1
            intento = 0
            while True:
                intento += 1
                try:
                    response = client.models.generate_content(
                        model=candidato,
                        contents=contents,
                        config=config,
                    )
                    modelo_usado = candidato
                    break
                except genai_errors.APIError as exc:
                    msg = str(exc)
                    status_code = getattr(exc, "code", None)
                    if status_code in {401, 403} or "API_KEY_INVALID" in msg or "PERMISSION_DENIED" in msg:
                        raise GeminiAuthError(
                            "La GEMINI_API_KEY fue rechazada o no tiene permisos para este modelo."
                        ) from exc
                    if status_code in {408, 504} or "DEADLINE_EXCEEDED" in msg:
                        raise GeminiTimeoutError("Tiempo de espera agotado al consultar Gemini.") from exc

                    es_429, es_503, es_404 = _clasificar_error_api(exc)
                    if es_429:
                        vio_429 = True
                        _agotados_hoy.add(par)
                        logger.warning("Agente: cuota 429 en %s; rotando al siguiente par.", candidato)
                        break
                    if es_404:
                        logger.warning("Agente: modelo %s no disponible (404), pasando al siguiente.", candidato)
                        break
                    if es_503:
                        vio_503 = True
                        if intento < 2:
                            time.sleep(1.0)
                            continue
                        break
                    raise GeminiServiceError(f"Error de API Gemini en agente: {msg}") from exc
                except TimeoutError as exc:
                    raise GeminiTimeoutError("Tiempo de espera agotado al consultar Gemini.") from exc
                except Exception as exc:
                    if "timeout" in str(exc).lower():
                        raise GeminiTimeoutError("Tiempo de espera agotado al consultar Gemini.") from exc
                    raise GeminiServiceError(f"Error inesperado en agente Gemini: {exc}") from exc

            if response is not None:
                break
        if response is not None:
            break

    if response is None:
        if (vio_429 and not vio_503) or (vio_429 and pares_probados == 0):
            raise GeminiQuotaError(
                "Se alcanzó el límite gratuito diario en los modelos/claves configurados. "
                "Agrega otra API Key en .env o espera el reinicio."
            )
        if vio_503:
            raise GeminiUnavailableError(
                "El agente tiene alta demanda temporal en este momento. Reintenta en unos segundos."
            )
        raise GeminiQuotaError(
            "Se alcanzó el límite gratuito diario en los modelos/claves configurados. "
            "Agrega otra API Key en .env o espera el reinicio."
        )

    texto_final = _sanitizar_falsa_seguridad((response.text or "").strip())
    if not texto_final:
        raise GeminiServiceError("El agente devolvió una respuesta vacía.")

    logger.info(
        "Agente Prevencionista completado modelo=%s herramientas=%s duracion=%.2fs",
        modelo_usado,
        herramientas_usadas,
        time.perf_counter() - t_inicio,
    )

    return RespuestaConsultaAgente(
        respuesta=texto_final,
        herramientas_usadas=herramientas_usadas,
        citas_legales=list(citas_por_id.values()),
        modelo_usado=modelo_usado,
    )
