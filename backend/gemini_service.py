"""Cliente multimodal Gemini (google-genai) con procesamiento efímero Zero-PII en RAM."""

from __future__ import annotations

import io
import json
import logging
import re
import time

from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from PIL import Image, UnidentifiedImageError

from backend.config import (
    GEMINI_FALLBACK_MODELS,
    GEMINI_MODEL,
    GEMINI_TIMEOUT_SECONDS,
    get_gemini_api_keys,
    is_gemini_configured,
)
from backend.prompts import construir_prompt_sistema, construir_prompt_usuario
from backend.schemas import PerfilMYPE, RespuestaVisualGemini, ResumenMTPE

logger = logging.getLogger(__name__)
_agotados_hoy: set[tuple[str, str]] = set()


class GeminiServiceError(Exception):
    """Error base del servicio Gemini."""


class GeminiNotConfiguredError(GeminiServiceError):
    """Falta GEMINI_API_KEY válida en el entorno."""


class GeminiQuotaError(GeminiServiceError):
    """Cuota o límite de peticiones excedido (429 / RESOURCE_EXHAUSTED)."""


class GeminiUnavailableError(GeminiServiceError):
    """Todos los modelos están temporalmente saturados o no disponibles (503)."""


class GeminiAuthError(GeminiServiceError):
    """Clave de API inválida o sin permisos (401 / 403)."""


class GeminiTimeoutError(GeminiServiceError):
    """Tiempo de espera agotado al consultar Gemini."""


class GeminiInvalidImageError(GeminiServiceError):
    """El archivo subido no es una imagen válida legible."""


def _validar_imagen_en_ram(image_bytes: bytes) -> None:
    """Verifica en memoria RAM que los bytes correspondan a una imagen válida (Zero-PII)."""
    if not image_bytes:
        raise GeminiInvalidImageError("La imagen está vacía.")
    try:
        with Image.open(io.BytesIO(image_bytes)) as img:
            img.verify()
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise GeminiInvalidImageError(f"Archivo de imagen inválido o dañado: {exc}") from exc


def _sanitizar_falsa_seguridad(texto: str) -> str:
    """Evita que el texto final use la palabra prohibida 'Cumples'."""
    return re.sub(
        r"\bcumples\b",
        "no se observan incumplimientos evidentes en la foto",
        texto,
        flags=re.IGNORECASE,
    )


def _sanitizar_respuesta(respuesta: RespuestaVisualGemini) -> RespuestaVisualGemini:
    respuesta.mensaje_calidad = _sanitizar_falsa_seguridad(respuesta.mensaje_calidad)
    respuesta.resumen_espacio = _sanitizar_falsa_seguridad(respuesta.resumen_espacio)
    if respuesta.calidad_imagen == "INSUFICIENTE":
        respuesta.hallazgos = []
        return respuesta
    for h in respuesta.hallazgos:
        h.titulo = _sanitizar_falsa_seguridad(h.titulo)
        h.descripcion_simple = _sanitizar_falsa_seguridad(h.descripcion_simple)
        h.accion_correctiva = _sanitizar_falsa_seguridad(h.accion_correctiva)
    return respuesta


def _clasificar_error_api(exc: genai_errors.APIError) -> tuple[bool, bool, bool]:
    """Devuelve (es_429_cuota, es_503_saturado, es_404_no_encontrado)."""
    msg = str(exc).upper()
    status_code = getattr(exc, "code", None)
    es_429 = status_code == 429 or "RESOURCE_EXHAUSTED" in msg or " 429" in msg
    es_503 = status_code == 503 or "UNAVAILABLE" in msg or " 503" in msg
    es_404 = status_code == 404 or "NOT_FOUND" in msg or " 404" in msg
    return es_429, es_503, es_404


def analizar_imagen_sst(
    image_bytes: bytes,
    mime_type: str,
    perfil: PerfilMYPE,
    contexto_mtpe: ResumenMTPE,
    model_name: str | None = None,
    origen: str = "foto",
) -> tuple[RespuestaVisualGemini, str]:
    """Ejecuta el análisis visual multimodal rotando pares (api_key, modelo) en RAM."""
    api_keys = get_gemini_api_keys()
    if not api_keys or not is_gemini_configured():
        raise GeminiNotConfiguredError(
            "GEMINI_API_KEY no está configurada en .env o tiene el valor de ejemplo."
        )

    _validar_imagen_en_ram(image_bytes)
    modelo_principal = (model_name or GEMINI_MODEL).strip()
    modelos_candidatos: list[str] = [modelo_principal]
    for fb in GEMINI_FALLBACK_MODELS:
        if fb and fb not in modelos_candidatos:
            modelos_candidatos.append(fb)

    system_prompt = construir_prompt_sistema(perfil, contexto_mtpe)
    user_prompt = construir_prompt_usuario(perfil, origen=origen)

    base_config_kwargs: dict[str, object] = {
        "system_instruction": system_prompt,
        "response_mime_type": "application/json",
        "response_json_schema": RespuestaVisualGemini.model_json_schema(),
        "temperature": 0.2,
    }
    config_sin_thinking = types.GenerateContentConfig(**base_config_kwargs)
    config_preferida = config_sin_thinking
    if origen == "vigia":
        try:
            config_preferida = types.GenerateContentConfig(
                **base_config_kwargs,
                thinking_config=types.ThinkingConfig(thinking_level="LOW"),
            )
        except Exception:
            config_preferida = config_sin_thinking

    contents = [
        types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
        user_prompt,
    ]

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
            usar_thinking = origen == "vigia" and config_preferida is not config_sin_thinking
            while True:
                intento += 1
                cfg_actual = config_preferida if usar_thinking else config_sin_thinking
                try:
                    response = client.models.generate_content(
                        model=candidato,
                        contents=contents,
                        config=cfg_actual,
                    )
                    modelo_usado = candidato
                    break
                except genai_errors.APIError as exc:
                    msg = str(exc)
                    status_code = getattr(exc, "code", None)
                    if usar_thinking and (
                        "thinking" in msg.lower() or status_code == 400
                    ):
                        usar_thinking = False
                        logger.info("Modelo %s no aceptó thinking_config, reintentando sin él.", candidato)
                        continue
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
                        logger.warning("Cuota 429 en %s; saltando de inmediato al siguiente par.", candidato)
                        break
                    if es_404:
                        logger.warning("Modelo %s no disponible (404), pasando al siguiente fallback.", candidato)
                        break
                    if es_503:
                        vio_503 = True
                        logger.warning(
                            "Saturación 503 en %s (intento %s): %s",
                            candidato,
                            intento,
                            msg.splitlines()[0][:120],
                        )
                        if intento < 2:
                            time.sleep(1.0)
                            continue
                        break
                    raise GeminiServiceError(f"Error de API Gemini: {msg}") from exc
                except TimeoutError as exc:
                    raise GeminiTimeoutError("Tiempo de espera agotado al consultar Gemini.") from exc
                except Exception as exc:
                    if "timeout" in str(exc).lower():
                        raise GeminiTimeoutError("Tiempo de espera agotado al consultar Gemini.") from exc
                    raise GeminiServiceError(f"Error inesperado al invocar Gemini: {exc}") from exc

            if response is not None:
                break
        if response is not None:
            break

    if response is None:
        if vio_429 and not vio_503:
            raise GeminiQuotaError(
                "Se alcanzó el límite gratuito diario en los modelos/claves configurados. "
                "Agrega otra API Key en .env o espera el reinicio."
            )
        if vio_429 and pares_probados == 0:
            raise GeminiQuotaError(
                "Se alcanzó el límite gratuito diario en los modelos/claves configurados. "
                "Agrega otra API Key en .env o espera el reinicio."
            )
        if vio_503:
            raise GeminiUnavailableError(
                "Los servidores de análisis tienen alta demanda temporal. Reintenta en unos segundos."
            )
        raise GeminiQuotaError(
            "Se alcanzó el límite gratuito diario en los modelos/claves configurados. "
            "Agrega otra API Key en .env o espera el reinicio."
        )

    raw_text = (response.text or "").strip()
    if not raw_text:
        raise GeminiServiceError("Gemini devolvió una respuesta vacía.")

    try:
        payload = json.loads(raw_text)
        parsed = RespuestaVisualGemini.model_validate(payload)
    except Exception as exc:
        raise GeminiServiceError(f"La respuesta JSON de Gemini no cumplió el esquema: {exc}") from exc

    logger.info(
        "Gemini completado origen=%s modelo=%s duracion=%.2fs",
        origen,
        modelo_usado,
        time.perf_counter() - t_inicio,
    )
    return _sanitizar_respuesta(parsed), modelo_usado
