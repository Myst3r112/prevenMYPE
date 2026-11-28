"""Cliente multimodal Gemini (google-genai) con procesamiento efímero Zero-PII en RAM."""

from __future__ import annotations

import io
import json
import re

from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from PIL import Image, UnidentifiedImageError

from backend.config import (
    GEMINI_API_KEY,
    GEMINI_MODEL,
    GEMINI_TIMEOUT_SECONDS,
    is_gemini_configured,
)
from backend.prompts import construir_prompt_sistema, construir_prompt_usuario
from backend.schemas import PerfilMYPE, RespuestaVisualGemini, ResumenMTPE


class GeminiServiceError(Exception):
    """Error base del servicio Gemini."""


class GeminiNotConfiguredError(GeminiServiceError):
    """Falta GEMINI_API_KEY válida en el entorno."""


class GeminiQuotaError(GeminiServiceError):
    """Cuota o límite de peticiones excedido (429 / RESOURCE_EXHAUSTED)."""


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


def analizar_imagen_sst(
    image_bytes: bytes,
    mime_type: str,
    perfil: PerfilMYPE,
    contexto_mtpe: ResumenMTPE,
    model_name: str | None = None,
) -> tuple[RespuestaVisualGemini, str]:
    """Ejecuta el análisis visual multimodal usando Structured Outputs solo en RAM."""
    if not is_gemini_configured():
        raise GeminiNotConfiguredError(
            "GEMINI_API_KEY no está configurada en .env o tiene el valor de ejemplo."
        )

    _validar_imagen_en_ram(image_bytes)
    modelo = (model_name or GEMINI_MODEL).strip()

    client = genai.Client(
        api_key=GEMINI_API_KEY,
        http_options=types.HttpOptions(timeout=GEMINI_TIMEOUT_SECONDS * 1000),
    )

    system_prompt = construir_prompt_sistema(perfil, contexto_mtpe)
    user_prompt = construir_prompt_usuario(perfil)

    try:
        response = client.models.generate_content(
            model=modelo,
            contents=[
                types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
                user_prompt,
            ],
            config=types.GenerateContentConfig(
                system_instruction=system_prompt,
                response_mime_type="application/json",
                response_json_schema=RespuestaVisualGemini.model_json_schema(),
                temperature=0.2,
            ),
        )
    except genai_errors.APIError as exc:
        msg = str(exc)
        status_code = getattr(exc, "code", None)
        if status_code == 429 or "RESOURCE_EXHAUSTED" in msg or "429" in msg:
            raise GeminiQuotaError(
                "Se alcanzó el límite de cuota o velocidad de la API de Gemini (429)."
            ) from exc
        if status_code in {401, 403} or "API_KEY_INVALID" in msg or "PERMISSION_DENIED" in msg:
            raise GeminiAuthError(
                "La GEMINI_API_KEY fue rechazada o no tiene permisos para este modelo."
            ) from exc
        if status_code in {408, 504} or "DEADLINE_EXCEEDED" in msg:
            raise GeminiTimeoutError("Tiempo de espera agotado al consultar Gemini.") from exc
        raise GeminiServiceError(f"Error de API Gemini: {msg}") from exc
    except TimeoutError as exc:
        raise GeminiTimeoutError("Tiempo de espera agotado al consultar Gemini.") from exc
    except Exception as exc:
        if "timeout" in str(exc).lower():
            raise GeminiTimeoutError("Tiempo de espera agotado al consultar Gemini.") from exc
        raise GeminiServiceError(f"Error inesperado al invocar Gemini: {exc}") from exc

    raw_text = (response.text or "").strip()
    if not raw_text:
        raise GeminiServiceError("Gemini devolvió una respuesta vacía.")

    try:
        payload = json.loads(raw_text)
        parsed = RespuestaVisualGemini.model_validate(payload)
    except Exception as exc:
        raise GeminiServiceError(f"La respuesta JSON de Gemini no cumplió el esquema: {exc}") from exc

    return _sanitizar_respuesta(parsed), modelo
