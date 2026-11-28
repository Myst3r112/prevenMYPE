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
    GEMINI_API_KEY,
    GEMINI_FALLBACK_MODELS,
    GEMINI_MODEL,
    GEMINI_TIMEOUT_SECONDS,
    is_gemini_configured,
)
from backend.prompts import construir_prompt_sistema, construir_prompt_usuario
from backend.schemas import PerfilMYPE, RespuestaVisualGemini, ResumenMTPE

logger = logging.getLogger(__name__)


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


def _clasificar_error_temporal(exc: genai_errors.APIError) -> tuple[bool, bool]:
    """Devuelve (es_temporal_503_429, es_modelo_no_encontrado_404)."""
    msg = str(exc).upper()
    status_code = getattr(exc, "code", None)
    es_404 = status_code == 404 or "NOT_FOUND" in msg or " 404" in msg
    es_temporal = (
        status_code in {429, 503}
        or "RESOURCE_EXHAUSTED" in msg
        or "UNAVAILABLE" in msg
        or " 429" in msg
        or " 503" in msg
    )
    return es_temporal, es_404


def analizar_imagen_sst(
    image_bytes: bytes,
    mime_type: str,
    perfil: PerfilMYPE,
    contexto_mtpe: ResumenMTPE,
    model_name: str | None = None,
    origen: str = "foto",
) -> tuple[RespuestaVisualGemini, str]:
    """Ejecuta el análisis visual multimodal con reintentos y fallback automático en RAM."""
    if not is_gemini_configured():
        raise GeminiNotConfiguredError(
            "GEMINI_API_KEY no está configurada en .env o tiene el valor de ejemplo."
        )

    _validar_imagen_en_ram(image_bytes)
    es_vigia = origen == "vigia"
    modelo_principal = (model_name or GEMINI_MODEL).strip()
    modelos_candidatos: list[str] = [modelo_principal]
    fallbacks = GEMINI_FALLBACK_MODELS[:1] if es_vigia else GEMINI_FALLBACK_MODELS
    for fb in fallbacks:
        if fb and fb not in modelos_candidatos:
            modelos_candidatos.append(fb)

    client = genai.Client(
        api_key=GEMINI_API_KEY,
        http_options=types.HttpOptions(timeout=GEMINI_TIMEOUT_SECONDS * 1000),
    )

    system_prompt = construir_prompt_sistema(perfil, contexto_mtpe)
    user_prompt = construir_prompt_usuario(perfil)
    config = types.GenerateContentConfig(
        system_instruction=system_prompt,
        response_mime_type="application/json",
        response_json_schema=RespuestaVisualGemini.model_json_schema(),
        temperature=0.2,
    )
    contents = [
        types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
        user_prompt,
    ]

    response = None
    modelo_usado = modelo_principal

    for idx_modelo, candidato in enumerate(modelos_candidatos):
        intentos = 2 if idx_modelo == 0 else 1
        for intento in range(1, intentos + 1):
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

                es_temporal, es_404 = _clasificar_error_temporal(exc)
                if es_404:
                    logger.warning("Modelo %s no disponible (404), pasando al siguiente fallback.", candidato)
                    break
                if es_temporal:
                    logger.warning(
                        "Error temporal en %s (intento %s/%s): %s",
                        candidato,
                        intento,
                        intentos,
                        msg.splitlines()[0][:120],
                    )
                    if intento < intentos:
                        time.sleep(1.0 if es_vigia else 1.5)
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

    if response is None:
        raise GeminiUnavailableError(
            "El sistema de análisis tiene alta demanda en este momento. Espera unos segundos y vuelve a intentar."
        )

    raw_text = (response.text or "").strip()
    if not raw_text:
        raise GeminiServiceError("Gemini devolvió una respuesta vacía.")

    try:
        payload = json.loads(raw_text)
        parsed = RespuestaVisualGemini.model_validate(payload)
    except Exception as exc:
        raise GeminiServiceError(f"La respuesta JSON de Gemini no cumplió el esquema: {exc}") from exc

    return _sanitizar_respuesta(parsed), modelo_usado
