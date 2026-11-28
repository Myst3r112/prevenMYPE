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
    GEMINI_VIGIA_MODEL,
    get_gemini_api_keys,
    is_gemini_configured,
)
from backend.prompts import (
    construir_prompt_audio,
    construir_prompt_entrevista,
    construir_prompt_evidencia,
    construir_prompt_sistema,
    construir_prompt_usuario,
)
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeoutError
from pydantic import BaseModel, Field

from backend.schemas import (
    PerfilMYPE,
    PreguntaEntrevistaMTPE,
    RespuestaPreguntaEntrevista,
    RespuestaVisualGemini,
    ResumenMTPE,
)

logger = logging.getLogger(__name__)
_agotados_hoy: set[tuple[str, str]] = set()
_CLIENT_POOL: dict[str, genai.Client] = {}


def _get_client(api_key: str) -> genai.Client:
    """Reutiliza una instancia persistente de genai.Client por api_key en RAM."""
    client = _CLIENT_POOL.get(api_key)
    if client is None:
        client = genai.Client(
            api_key=api_key,
            http_options=types.HttpOptions(timeout=GEMINI_TIMEOUT_SECONDS * 1000),
        )
        _CLIENT_POOL[api_key] = client
    return client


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


def _invocar_gemini_estructurado(
    contents: list[object],
    system_prompt: str,
    origen: str,
    model_name: str | None = None,
) -> tuple[RespuestaVisualGemini, str]:
    """Ejecuta Gemini con rotación de pares (api_key, modelo), RAM Zero-PII y JSON estricto."""
    api_keys = get_gemini_api_keys()
    if not api_keys or not is_gemini_configured():
        raise GeminiNotConfiguredError(
            "GEMINI_API_KEY no está configurada en .env o tiene el valor de ejemplo."
        )

    modelo_principal = (
        (model_name or GEMINI_VIGIA_MODEL).strip()
        if origen == "vigia"
        else (model_name or GEMINI_MODEL).strip()
    )
    modelos_candidatos: list[str] = [modelo_principal]
    if origen == "vigia" and GEMINI_MODEL and GEMINI_MODEL not in modelos_candidatos:
        modelos_candidatos.append(GEMINI_MODEL)
    for fb in GEMINI_FALLBACK_MODELS:
        if fb and fb not in modelos_candidatos:
            modelos_candidatos.append(fb)

    base_config_kwargs: dict[str, object] = {
        "system_instruction": system_prompt,
        "response_mime_type": "application/json",
        "response_json_schema": RespuestaVisualGemini.model_json_schema(),
        "temperature": 0.2,
    }
    if origen == "vigia":
        base_config_kwargs["max_output_tokens"] = 900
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

    t_inicio = time.perf_counter()
    response = None
    modelo_usado = modelo_principal
    vio_429 = False
    vio_503 = False
    pares_probados = 0

    for api_key in api_keys:
        client = _get_client(api_key)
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
                    if usar_thinking and ("thinking" in msg.lower() or status_code == 400):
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
        if (vio_429 and not vio_503) or (vio_429 and pares_probados == 0):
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


def analizar_imagen_sst(
    image_bytes: bytes,
    mime_type: str,
    perfil: PerfilMYPE,
    contexto_mtpe: ResumenMTPE,
    model_name: str | None = None,
    origen: str = "foto",
) -> tuple[RespuestaVisualGemini, str]:
    """Ejecuta el análisis visual multimodal con reintentos y fallback automático en RAM."""
    _validar_imagen_en_ram(image_bytes)
    system_prompt = construir_prompt_sistema(perfil, contexto_mtpe)
    user_prompt = construir_prompt_usuario(perfil, origen=origen)
    contents = [
        types.Part.from_bytes(data=image_bytes, mime_type=mime_type),
        user_prompt,
    ]
    return _invocar_gemini_estructurado(contents, system_prompt, origen=origen, model_name=model_name)


def analizar_audio_sst(
    audio_bytes: bytes,
    audio_mime: str,
    perfil: PerfilMYPE,
    contexto_mtpe: ResumenMTPE,
    image_bytes: bytes | None = None,
    image_mime: str | None = None,
    model_name: str | None = None,
) -> tuple[RespuestaVisualGemini, str]:
    """Analiza una nota de voz (y foto opcional) solo en memoria RAM."""
    if not audio_bytes:
        raise GeminiServiceError("El archivo de audio está vacío.")
    tiene_imagen = bool(image_bytes and image_mime)
    if tiene_imagen and image_bytes is not None:
        _validar_imagen_en_ram(image_bytes)

    system_prompt, user_prompt = construir_prompt_audio(perfil, contexto_mtpe, tiene_imagen)
    contents: list[object] = [types.Part.from_bytes(data=audio_bytes, mime_type=audio_mime)]
    if tiene_imagen and image_bytes is not None and image_mime is not None:
        contents.append(types.Part.from_bytes(data=image_bytes, mime_type=image_mime))
    contents.append(user_prompt)

    parsed, modelo_usado = _invocar_gemini_estructurado(
        contents, system_prompt, origen="voz", model_name=model_name
    )
    for h in parsed.hallazgos:
        if not tiene_imagen or h.tipo_evidencia == "CONTEXTO_VOZ_O_TEXTO":
            h.tipo_evidencia = "CONTEXTO_VOZ_O_TEXTO"
            h.nivel_certeza = "DECLARADO_POR_USUARIO"
            h.box_2d = None
    return parsed, modelo_usado


def evaluar_entrevista_sst(
    perfil: PerfilMYPE,
    contexto_mtpe: ResumenMTPE,
    respuestas: list[RespuestaPreguntaEntrevista],
    model_name: str | None = None,
) -> tuple[RespuestaVisualGemini, str]:
    """Evalúa las respuestas de la entrevista rápida MTPE devolviendo hallazgos estructurados."""
    system_prompt, user_prompt = construir_prompt_entrevista(perfil, contexto_mtpe, respuestas)
    parsed, modelo_usado = _invocar_gemini_estructurado(
        [user_prompt], system_prompt, origen="entrevista", model_name=model_name
    )
    parsed.calidad_imagen = "OK"
    for h in parsed.hallazgos:
        h.tipo_evidencia = "CONTEXTO_VOZ_O_TEXTO"
        h.nivel_certeza = "DECLARADO_POR_USUARIO"
        h.box_2d = None
    return parsed, modelo_usado


def analizar_evidencia_sst(
    media_bytes: bytes,
    media_mime: str,
    es_video: bool,
    perfil: PerfilMYPE,
    contexto_mtpe: ResumenMTPE,
    audio_bytes: bytes | None = None,
    audio_mime: str | None = None,
    model_name: str | None = None,
) -> tuple[RespuestaVisualGemini, str]:
    """Analiza nativamente una foto o video (+ audio descriptivo opcional) en memoria RAM."""
    if not media_bytes:
        raise GeminiInvalidImageError("El archivo de evidencia está vacío.")
    if not es_video:
        _validar_imagen_en_ram(media_bytes)

    tiene_audio = bool(audio_bytes and audio_mime)
    system_prompt, user_prompt = construir_prompt_evidencia(
        perfil=perfil,
        contexto_mtpe=contexto_mtpe,
        es_video=es_video,
        tiene_audio=tiene_audio,
    )
    contents: list[object] = [types.Part.from_bytes(data=media_bytes, mime_type=media_mime)]
    if tiene_audio and audio_bytes is not None and audio_mime is not None:
        contents.append(types.Part.from_bytes(data=audio_bytes, mime_type=audio_mime))
    contents.append(user_prompt)

    parsed, modelo_usado = _invocar_gemini_estructurado(
        contents,
        system_prompt,
        origen="video" if es_video else "foto",
        model_name=model_name,
    )
    for h in parsed.hallazgos:
        if h.tipo_evidencia == "CONTEXTO_VOZ_O_TEXTO":
            h.nivel_certeza = "DECLARADO_POR_USUARIO"
            h.box_2d = None
            h.timestamp_segundos = None
    return parsed, modelo_usado


class _RespuestaPreguntasDinamicas(BaseModel):
    """Esquema estructurado para las 5 preguntas conductuales generadas por Gemini."""

    preguntas: list[PreguntaEntrevistaMTPE] = Field(min_length=5, max_length=5)


def generar_preguntas_entrevista_dinamicas(
    rubro_ui: str,
    region: str,
    contexto_mtpe: ResumenMTPE,
    hallazgos_camara: list[str] | None = None,
    timeout_seconds: int = 8,
) -> list[PreguntaEntrevistaMTPE]:
    """Genera 5 preguntas conductuales cotidianas con gemini-3.6-flash (timeout corto 8 s)."""
    api_keys = get_gemini_api_keys()
    if not api_keys or not is_gemini_configured():
        raise GeminiNotConfiguredError("GEMINI_API_KEY no configurada.")

    causas_txt = ", ".join(c.nombre for c in contexto_mtpe.top_causas_accidentes[:3]) or "caídas o golpes"
    enf_txt = ", ".join(e.nombre for e in contexto_mtpe.top_enfermedades[:3]) or "ruido o posturas forzadas"
    cam_items = [h.strip() for h in (hallazgos_camara or []) if h and h.strip()][:5]
    cam_txt = (
        "; ".join(cam_items)
        if cam_items
        else "Sin hallazgos activos en cámara por ahora."
    )

    prompt = (
        f"Genera exactamente 5 preguntas conductuales breves en español peruano cotidiano para el dueño o "
        f"encargado de un negocio de rubro '{contexto_mtpe.rubro_etiqueta}' ({rubro_ui}) en '{region}'.\n"
        f"- Causas reales MTPE en el rubro: {causas_txt}.\n"
        f"- Enfermedades ocupacionales MTPE en el rubro: {enf_txt}.\n"
        f"- Hallazgos recientes detectados por cámara: {cam_txt}.\n\n"
        "REGLAS ESTRICTAS:\n"
        "1. Pregunta sobre hechos concretos del día a día (ej. si tienen que gritar para escucharse, si hay cables "
        "parchados con cinta, si cargan peso solos, si el piso queda con agua/grasa, si alguien siente fatiga o calor). "
        "NO uses jerga técnica (ni 'IPERC', 'EPP', 'ergonomía', 'protocolo') ni preguntas obvias que induzcan a responder 'Sí'.\n"
        "2. Incluye al menos 2 preguntas sobre puntos ciegos que una cámara NO ve (ruido, vapores/olores, posturas, turnos largos).\n"
        "3. Si hay hallazgos recientes en cámara, incluye 1 pregunta breve de seguimiento sobre si ese problema ocurre seguido.\n"
        "4. Usa id_pregunta exactos: P-01, P-02, P-03, P-04, P-05.\n"
        "5. En causa_mtpe_relacionada indica brevemente la causa MTPE o punto ciego asociado, y en categoria_sst usa "
        "una categoría corta (Locativo, Eléctrico, Mecánico, Ruido/Químico, Ergonomía, Incendio o General)."
    )

    modelo_rapido = "gemini-3.6-flash"
    cfg_kwargs: dict[str, object] = {
        "response_mime_type": "application/json",
        "response_json_schema": _RespuestaPreguntasDinamicas.model_json_schema(),
        "temperature": 0.5,
        "max_output_tokens": 1600,
    }
    try:
        cfg = types.GenerateContentConfig(
            **cfg_kwargs,
            thinking_config=types.ThinkingConfig(thinking_level="LOW"),
        )
    except Exception:
        cfg = types.GenerateContentConfig(**cfg_kwargs)

    last_exc: Exception | None = None
    http_timeout_ms = max(10, timeout_seconds) * 1000
    for api_key in api_keys:
        if (api_key, modelo_rapido) in _agotados_hoy:
            continue
        try:
            client = genai.Client(
                api_key=api_key,
                http_options=types.HttpOptions(timeout=http_timeout_ms),
            )
            with ThreadPoolExecutor(max_workers=1) as pool:
                fut = pool.submit(
                    client.models.generate_content,
                    model=modelo_rapido,
                    contents=[prompt],
                    config=cfg,
                )
                res = fut.result(timeout=timeout_seconds)
            raw = (res.text or "").strip()
            if not raw:
                continue
            parsed = _RespuestaPreguntasDinamicas.model_validate(json.loads(raw))
            for idx, p in enumerate(parsed.preguntas, start=1):
                p.id_pregunta = f"P-{idx:02d}"
                if idx in {4, 5} and "MTPE" not in p.causa_mtpe_relacionada.upper():
                    p.causa_mtpe_relacionada = f"MTPE · {p.causa_mtpe_relacionada}"
            return parsed.preguntas
        except FutureTimeoutError as exc:
            last_exc = exc
            continue
        except Exception as exc:
            last_exc = exc
            if "429" in str(exc) or "RESOURCE_EXHAUSTED" in str(exc).upper():
                _agotados_hoy.add((api_key, modelo_rapido))
            continue

    raise GeminiServiceError(f"No se pudieron generar preguntas dinámicas: {last_exc}")
