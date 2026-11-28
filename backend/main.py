"""Aplicación FastAPI principal para el Corte 1 (Backend Núcleo) de PrevénMYPE."""

from __future__ import annotations

import asyncio
import logging
import time
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend import agent_service, alerts_store, mtpe_service, rag_service, sunafil_service
from backend.config import (
    AVISO_LIMITES_ESTANDAR,
    BASE_DIR,
    COSTO_ORDER,
    GEMINI_MODEL,
    NOTA_METODOLOGICA_MTPE,
    RUBROS_UI,
    SEVERIDAD_ORDER,
    TIPOS_EMPRESA,
    TRAMOS_TRABAJADORES,
    is_gemini_configured,
)
from backend.gemini_service import (
    GeminiAuthError,
    GeminiInvalidImageError,
    GeminiNotConfiguredError,
    GeminiQuotaError,
    GeminiServiceError,
    GeminiTimeoutError,
    GeminiUnavailableError,
    analizar_audio_sst,
    analizar_evidencia_sst,
    analizar_imagen_sst,
    evaluar_entrevista_sst,
    generar_preguntas_entrevista_dinamicas,
)
from backend.schemas import (
    ActualizarEstadoAlertaRequest,
    AlertaVigia,
    HallazgoEnriquecido,
    PerfilMYPE,
    PreguntaEntrevistaMTPE,
    ReporteAuditoria,
    RespuestaConsultaAgente,
    RespuestaVisualGemini,
    ResumenMTPE,
    RolUsuario,
    RubroUI,
    SolicitudConsultaAgente,
    SolicitudEntrevistaEvaluar,
    TipoEmpresa,
    TramoTrabajadores,
)

logger = logging.getLogger(__name__)
_MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB
_MAX_VIDEO_BYTES = 20 * 1024 * 1024  # 20 MB
_MAX_AUDIO_BYTES = 10 * 1024 * 1024  # 10 MB
_ALLOWED_MIME_TYPES = {"image/jpeg", "image/jpg", "image/png", "image/webp"}
_ALLOWED_VIDEO_MIME_TYPES = {"video/mp4", "video/webm", "video/quicktime"}
_AUDIO_MIME_ALIASES = {
    "audio/webm": "audio/webm",
    "video/webm": "audio/webm",
    "audio/ogg": "audio/ogg",
    "audio/mp4": "audio/mp4",
    "audio/x-m4a": "audio/mp4",
    "audio/m4a": "audio/mp4",
    "audio/mpeg": "audio/mpeg",
    "audio/mp3": "audio/mpeg",
    "audio/wav": "audio/wav",
    "audio/x-wav": "audio/wav",
    "audio/wave": "audio/wav",
}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Precarga datasets del MTPE, tabla SUNAFIL e índice RAG al iniciar el servidor."""
    mtpe_service.inicializar_mtpe()
    sunafil_service.inicializar_sunafil()
    rag_service.inicializar_rag()
    yield


app = FastAPI(
    title="PrevénMYPE API",
    description="PrevénMYPE — Asistente multimodal de prevención SST para MYPE del Perú (Modo Vigía, Espejo /supervisor y Carriles Inclusivos).",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

FRONTEND_DIR = BASE_DIR / "frontend"
if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/", include_in_schema=False)
def serve_frontend() -> FileResponse:
    """Sirve la interfaz web móvil de PrevénMYPE en la ruta raíz."""
    return FileResponse(FRONTEND_DIR / "index.html")


@app.get("/supervisor", include_in_schema=False)
def serve_supervisor() -> FileResponse:
    """Sirve la vista espejo móvil del supervisor (/supervisor)."""
    return FileResponse(FRONTEND_DIR / "supervisor.html")


@app.get("/api/health")
def health_check() -> dict[str, object]:
    """Verifica el estado de MTPE, tabla SUNAFIL, índice RAG y configuración Gemini."""
    return {
        "status": "ok",
        "mtpe": mtpe_service.estado_servicio(),
        "sunafil": sunafil_service.estado_servicio(),
        "rag": rag_service.estado_servicio(),
        "gemini": {
            "api_key_configurada": is_gemini_configured(),
            "modelo_configurado": GEMINI_MODEL,
        },
    }


@app.get("/api/catalogos")
def obtener_catalogos() -> dict[str, object]:
    """Devuelve los 6 rubros amigables con sus 3 preguntas disparadoras, regiones reales y tramos."""
    return {
        "rubros": [
            {
                "codigo": cfg["codigo"],
                "etiqueta": cfg["etiqueta"],
                "descripcion_corta": cfg["descripcion_corta"],
                "preguntas_disparadoras": cfg["preguntas_disparadoras"],
            }
            for cfg in RUBROS_UI.values()
        ],
        "regiones": mtpe_service.obtener_regiones_disponibles(),
        "tipos_empresa": TIPOS_EMPRESA,
        "tramos_trabajadores": TRAMOS_TRABAJADORES,
        "umbral_legal_trabajadores": 20,
    }


def _lanzar_http_gemini(exc: Exception) -> HTTPException:
    if isinstance(exc, GeminiInvalidImageError):
        return HTTPException(status_code=400, detail=str(exc))
    if isinstance(exc, (GeminiNotConfiguredError, GeminiUnavailableError)):
        return HTTPException(status_code=503, detail=str(exc))
    if isinstance(exc, GeminiAuthError):
        return HTTPException(status_code=401, detail=str(exc))
    if isinstance(exc, GeminiQuotaError):
        return HTTPException(status_code=429, detail=str(exc))
    if isinstance(exc, GeminiTimeoutError):
        return HTTPException(status_code=504, detail=str(exc))
    return HTTPException(status_code=502, detail=str(exc))


async def _construir_reporte_auditoria(
    perfil: PerfilMYPE,
    respuesta_gemini: RespuestaVisualGemini,
    resumen_mtpe: ResumenMTPE,
    modelo_usado: str,
    origen: str = "foto",
    t_gemini: float = 0.0,
    t_total_inicio: float | None = None,
    image_bytes_para_vigia: bytes | None = None,
    camara_id: str = "CAM 01",
) -> ReporteAuditoria:
    """Pipeline compartido: Severidad->Costo, RAG en lote, SUNAFIL 2026 y Pre-IPERC."""
    inicio = t_total_inicio if t_total_inicio is not None else time.perf_counter()

    hallazgos_crudos = (
        []
        if respuesta_gemini.calidad_imagen == "INSUFICIENTE"
        else sorted(
            respuesta_gemini.hallazgos,
            key=lambda h: (
                SEVERIDAD_ORDER.get(h.gravedad_sunafil, 99),
                COSTO_ORDER.get(h.costo_estimado_tier, 99),
            ),
        )
    )

    t_rag_inicio = time.perf_counter()
    consultas_rag = [
        (f"{h.titulo}. {h.descripcion_simple} {h.accion_correctiva}", h.categoria_sst)
        for h in hallazgos_crudos
    ]
    citas_lote = (
        await asyncio.to_thread(
            rag_service.buscar_normativa_lote,
            consultas_rag,
            2,
            origen == "vigia",
        )
        if consultas_rag
        else []
    )
    t_rag = time.perf_counter() - t_rag_inicio

    hallazgos_enriquecidos: list[HallazgoEnriquecido] = []
    for idx, h in enumerate(hallazgos_crudos, start=1):
        citas = citas_lote[idx - 1] if idx - 1 < len(citas_lote) else []
        hallazgos_enriquecidos.append(
            HallazgoEnriquecido(
                id_hallazgo=f"H-{idx:02d}",
                orden_prioridad=idx,
                titulo=h.titulo,
                descripcion_simple=h.descripcion_simple,
                accion_correctiva=h.accion_correctiva,
                categoria_sst=h.categoria_sst,
                gravedad_sunafil=h.gravedad_sunafil,
                costo_estimado_tier=h.costo_estimado_tier,
                tipo_evidencia=h.tipo_evidencia,
                nivel_certeza=h.nivel_certeza,
                box_2d=None if respuesta_gemini.calidad_imagen == "INSUFICIENTE" else h.box_2d,
                timestamp_segundos=(
                    None if respuesta_gemini.calidad_imagen == "INSUFICIENTE" else h.timestamp_segundos
                ),
                citas_legales=citas,
            )
        )

    logger.info(
        "Pipeline PrevénMYPE origen=%s modelo=%s gemini=%.2fs rag=%.2fs total=%.2fs hallazgos=%d",
        origen,
        modelo_usado,
        t_gemini,
        t_rag,
        time.perf_counter() - inicio,
        len(hallazgos_enriquecidos),
    )

    simulacion_sunafil = sunafil_service.calcular_exposicion_sunafil(
        tipo_empresa=perfil.tipo_empresa,
        tramo_trabajadores=perfil.tramo_trabajadores,
        gravedades=[h.gravedad_sunafil for h in hallazgos_enriquecidos],
    )
    obligaciones_mype, pre_iperc = sunafil_service.generar_paquete_mype(
        tipo_empresa=perfil.tipo_empresa,
        tramo_trabajadores=perfil.tramo_trabajadores,
        hallazgos=hallazgos_enriquecidos,
    )

    id_alerta_registrada: str | None = None
    if origen == "vigia" and respuesta_gemini.calidad_imagen == "OK" and image_bytes_para_vigia:
        hallazgos_criticos = [
            h for h in hallazgos_enriquecidos if h.gravedad_sunafil in {"MUY_GRAVE", "GRAVE"}
        ]
        if hallazgos_criticos:
            snapshot_b64 = alerts_store.crear_miniatura_base64(image_bytes_para_vigia)
            alerta = alerts_store.registrar_alerta(
                perfil=perfil,
                hallazgos_criticos=hallazgos_criticos,
                snapshot_base64=snapshot_b64,
                resumen_mtpe=resumen_mtpe,
                simulacion_sunafil=simulacion_sunafil,
                camara_id=camara_id,
            )
            id_alerta_registrada = alerta.id_alerta

    return ReporteAuditoria(
        perfil=perfil,
        calidad_imagen=respuesta_gemini.calidad_imagen,
        mensaje_calidad=respuesta_gemini.mensaje_calidad,
        resumen_espacio=respuesta_gemini.resumen_espacio,
        hallazgos=hallazgos_enriquecidos,
        resumen_mtpe=resumen_mtpe,
        simulacion_sunafil=simulacion_sunafil,
        obligaciones_mype=obligaciones_mype,
        pre_iperc=pre_iperc,
        aviso_limites=AVISO_LIMITES_ESTANDAR,
        nota_metodologica_mtpe=NOTA_METODOLOGICA_MTPE,
        modelo_usado=modelo_usado,
        id_alerta=id_alerta_registrada,
    )


@app.post("/api/analizar-visual", response_model=ReporteAuditoria)
async def analizar_visual(
    imagen: UploadFile = File(..., description="Fotografía del espacio de trabajo (solo RAM)."),
    rubro_ui: RubroUI = Form(...),
    region: str = Form("LIMA"),
    tipo_empresa: TipoEmpresa = Form("micro_remype"),
    tramo_trabajadores: TramoTrabajadores = Form("1-10"),
    rol_usuario: RolUsuario = Form("dueno_mype"),
    origen: Literal["foto", "vigia"] = Form("foto"),
    camara_id: str = Form("CAM 01"),
) -> ReporteAuditoria:
    """Pipeline visual: MTPE -> Gemini Vision (box_2d) -> Severidad/Costo -> RAG -> SUNAFIL -> Pre-IPERC."""
    content_type = (imagen.content_type or "image/jpeg").lower().split(";")[0].strip()
    if content_type not in _ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=400,
            detail="Formato de imagen no soportado. Usa JPG, PNG o WEBP.",
        )

    image_bytes = await imagen.read()
    if not image_bytes:
        raise HTTPException(status_code=400, detail="El archivo de imagen está vacío.")
    if len(image_bytes) > _MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=413,
            detail="La imagen supera el límite de 10 MB para procesamiento en memoria.",
        )

    mime_normalizado = "image/jpeg" if content_type == "image/jpg" else content_type
    rol_normalizado: RolUsuario = (
        rol_usuario if rol_usuario in {"dueno_mype", "supervisor_sst"} else "dueno_mype"
    )
    perfil = PerfilMYPE(
        rubro_ui=rubro_ui,
        region=region.strip() or "LIMA",
        tipo_empresa=tipo_empresa,
        tramo_trabajadores=tramo_trabajadores,
        rol_usuario=rol_normalizado,
    )

    t_total_inicio = time.perf_counter()
    resumen_mtpe = mtpe_service.consultar_siniestralidad_mtpe(perfil.rubro_ui, perfil.region)

    t_gemini_inicio = time.perf_counter()
    try:
        respuesta_gemini, modelo_usado = await asyncio.to_thread(
            analizar_imagen_sst,
            image_bytes=image_bytes,
            mime_type=mime_normalizado,
            perfil=perfil,
            contexto_mtpe=resumen_mtpe,
            origen=origen,
        )
    except GeminiServiceError as exc:
        raise _lanzar_http_gemini(exc) from exc
    t_gemini = time.perf_counter() - t_gemini_inicio

    return await _construir_reporte_auditoria(
        perfil=perfil,
        respuesta_gemini=respuesta_gemini,
        resumen_mtpe=resumen_mtpe,
        modelo_usado=modelo_usado,
        origen=origen,
        t_gemini=t_gemini,
        t_total_inicio=t_total_inicio,
        image_bytes_para_vigia=image_bytes,
        camara_id=camara_id,
    )


@app.post("/api/analizar-evidencia", response_model=ReporteAuditoria)
async def analizar_evidencia(
    evidencia: UploadFile = File(..., description="Foto (<=10 MB) o video (<=20 MB) del local (solo RAM)."),
    audio: UploadFile | None = File(None, description="Audio descriptivo opcional (solo RAM)."),
    rubro_ui: RubroUI = Form(...),
    region: str = Form("LIMA"),
    tipo_empresa: TipoEmpresa = Form("micro_remype"),
    tramo_trabajadores: TramoTrabajadores = Form("1-10"),
    rol_usuario: RolUsuario = Form("dueno_mype"),
) -> ReporteAuditoria:
    """Carril 2 multimodal: Foto o Video nativo + Audio descriptivo opcional en RAM."""
    ev_ct = (evidencia.content_type or "image/jpeg").lower().split(";")[0].strip()
    es_imagen = ev_ct in _ALLOWED_MIME_TYPES
    es_video = ev_ct in _ALLOWED_VIDEO_MIME_TYPES
    if not es_imagen and not es_video:
        raise HTTPException(
            status_code=400,
            detail="Formato no soportado. Sube una foto (JPG, PNG, WEBP) o un video (MP4, WebM, MOV).",
        )

    media_bytes = await evidencia.read()
    if not media_bytes:
        raise HTTPException(status_code=400, detail="El archivo de evidencia está vacío.")
    max_bytes = _MAX_VIDEO_BYTES if es_video else _MAX_IMAGE_BYTES
    if len(media_bytes) > max_bytes:
        limite_mb = 20 if es_video else 10
        raise HTTPException(
            status_code=413,
            detail=f"El archivo supera el límite de {limite_mb} MB para procesamiento en memoria.",
        )

    media_mime = "image/jpeg" if ev_ct == "image/jpg" else ev_ct

    audio_bytes: bytes | None = None
    audio_mime: str | None = None
    if audio is not None and audio.filename:
        aud_ct = (audio.content_type or "audio/webm").lower().split(";")[0].strip()
        audio_mime_norm = _AUDIO_MIME_ALIASES.get(aud_ct)
        if not audio_mime_norm:
            raise HTTPException(
                status_code=400,
                detail="Formato de audio descriptivo no soportado. Usa WebM, OGG, MP4/M4A, MP3 o WAV.",
            )
        audio_bytes = await audio.read()
        if len(audio_bytes) > _MAX_AUDIO_BYTES:
            raise HTTPException(status_code=413, detail="El audio descriptivo supera 10 MB.")
        if audio_bytes:
            audio_mime = audio_mime_norm
        else:
            audio_bytes = None

    rol_normalizado: RolUsuario = (
        rol_usuario if rol_usuario in {"dueno_mype", "supervisor_sst"} else "dueno_mype"
    )
    perfil = PerfilMYPE(
        rubro_ui=rubro_ui,
        region=region.strip() or "LIMA",
        tipo_empresa=tipo_empresa,
        tramo_trabajadores=tramo_trabajadores,
        rol_usuario=rol_normalizado,
    )

    t_total_inicio = time.perf_counter()
    resumen_mtpe = mtpe_service.consultar_siniestralidad_mtpe(perfil.rubro_ui, perfil.region)

    t_gemini_inicio = time.perf_counter()
    try:
        respuesta_gemini, modelo_usado = await asyncio.to_thread(
            analizar_evidencia_sst,
            media_bytes=media_bytes,
            media_mime=media_mime,
            es_video=es_video,
            perfil=perfil,
            contexto_mtpe=resumen_mtpe,
            audio_bytes=audio_bytes,
            audio_mime=audio_mime,
        )
    except GeminiServiceError as exc:
        raise _lanzar_http_gemini(exc) from exc
    t_gemini = time.perf_counter() - t_gemini_inicio

    return await _construir_reporte_auditoria(
        perfil=perfil,
        respuesta_gemini=respuesta_gemini,
        resumen_mtpe=resumen_mtpe,
        modelo_usado=modelo_usado,
        origen="video" if es_video else "foto",
        t_gemini=t_gemini,
        t_total_inicio=t_total_inicio,
    )


@app.post("/api/analizar-voz", response_model=ReporteAuditoria)
async def analizar_voz(
    audio: UploadFile = File(..., description="Nota de voz del usuario (solo RAM)."),
    imagen: UploadFile | None = File(None, description="Foto de apoyo opcional (solo RAM)."),
    rubro_ui: RubroUI = Form(...),
    region: str = Form("LIMA"),
    tipo_empresa: TipoEmpresa = Form("micro_remype"),
    tramo_trabajadores: TramoTrabajadores = Form("1-10"),
    rol_usuario: RolUsuario = Form("dueno_mype"),
) -> ReporteAuditoria:
    """Carril inclusivo de Audio Guiado (+ foto opcional) en memoria RAM."""
    audio_ct = (audio.content_type or "audio/webm").lower().split(";")[0].strip()
    audio_mime = _AUDIO_MIME_ALIASES.get(audio_ct)
    if not audio_mime:
        raise HTTPException(
            status_code=400,
            detail="Formato de audio no soportado. Usa WebM, OGG, MP4/M4A, MP3 o WAV.",
        )

    audio_bytes = await audio.read()
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="La nota de voz está vacía.")
    if len(audio_bytes) > _MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="El audio supera el límite de 10 MB.")

    image_bytes: bytes | None = None
    image_mime: str | None = None
    if imagen is not None and imagen.filename:
        img_ct = (imagen.content_type or "image/jpeg").lower().split(";")[0].strip()
        if img_ct not in _ALLOWED_MIME_TYPES:
            raise HTTPException(
                status_code=400,
                detail="Formato de foto de apoyo no soportado. Usa JPG, PNG o WEBP.",
            )
        image_bytes = await imagen.read()
        if len(image_bytes) > _MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="La foto de apoyo supera 10 MB.")
        if image_bytes:
            image_mime = "image/jpeg" if img_ct == "image/jpg" else img_ct
        else:
            image_bytes = None

    rol_normalizado: RolUsuario = (
        rol_usuario if rol_usuario in {"dueno_mype", "supervisor_sst"} else "dueno_mype"
    )
    perfil = PerfilMYPE(
        rubro_ui=rubro_ui,
        region=region.strip() or "LIMA",
        tipo_empresa=tipo_empresa,
        tramo_trabajadores=tramo_trabajadores,
        rol_usuario=rol_normalizado,
    )
    t_total_inicio = time.perf_counter()
    resumen_mtpe = mtpe_service.consultar_siniestralidad_mtpe(perfil.rubro_ui, perfil.region)

    t_gemini_inicio = time.perf_counter()
    try:
        respuesta_gemini, modelo_usado = await asyncio.to_thread(
            analizar_audio_sst,
            audio_bytes=audio_bytes,
            audio_mime=audio_mime,
            perfil=perfil,
            contexto_mtpe=resumen_mtpe,
            image_bytes=image_bytes,
            image_mime=image_mime,
        )
    except GeminiServiceError as exc:
        raise _lanzar_http_gemini(exc) from exc
    t_gemini = time.perf_counter() - t_gemini_inicio

    return await _construir_reporte_auditoria(
        perfil=perfil,
        respuesta_gemini=respuesta_gemini,
        resumen_mtpe=resumen_mtpe,
        modelo_usado=modelo_usado,
        origen="voz",
        t_gemini=t_gemini,
        t_total_inicio=t_total_inicio,
    )


@app.get("/api/entrevista-mtpe/preguntas", response_model=list[PreguntaEntrevistaMTPE])
def obtener_preguntas_entrevista_mtpe(
    rubro_ui: RubroUI,
    region: str = "LIMA",
    hallazgos_camara: str = "",
    dinamico: bool = True,
) -> list[PreguntaEntrevistaMTPE]:
    """Genera 5 preguntas conductuales combinando rubro, datos reales MTPE y hallazgos de cámara."""
    rubro_cfg = RUBROS_UI[rubro_ui]
    resumen = mtpe_service.consultar_siniestralidad_mtpe(rubro_ui, region)
    lista_camara = [h.strip() for h in (hallazgos_camara or "").split("|") if h.strip()]

    if dinamico and is_gemini_configured():
        try:
            preguntas_ia = generar_preguntas_entrevista_dinamicas(
                rubro_ui=rubro_ui,
                region=region,
                contexto_mtpe=resumen,
                hallazgos_camara=lista_camara,
                timeout_seconds=8,
            )
            if len(preguntas_ia) == 5:
                return preguntas_ia
        except Exception as exc:
            logger.warning("Fallback local de preguntas MTPE (dinamico): %s", exc)

    preguntas: list[PreguntaEntrevistaMTPE] = []
    for idx, texto in enumerate(rubro_cfg["preguntas_disparadoras"][:3], start=1):
        preguntas.append(
            PreguntaEntrevistaMTPE(
                id_pregunta=f"P-{idx:02d}",
                texto=texto,
                causa_mtpe_relacionada=f"Hecho frecuente en {rubro_cfg['etiqueta']}",
                categoria_sst="Locativo" if idx == 2 else "Mecánico",
            )
        )

    top_acc = (
        resumen.top_causas_accidentes[0].nombre
        if resumen.top_causas_accidentes
        else "CAÍDAS O GOLPES EN EL LOCAL"
    )
    if lista_camara:
        preguntas.append(
            PreguntaEntrevistaMTPE(
                id_pregunta="P-04",
                texto=(
                    f"La cámara detectó '{lista_camara[0]}'. "
                    "¿Esta situación ocurre casi todos los días cuando hay más apuro en el local?"
                ),
                causa_mtpe_relacionada=f"Seguimiento de cámara · MTPE: {top_acc}",
                categoria_sst="General",
            )
        )
    else:
        preguntas.append(
            PreguntaEntrevistaMTPE(
                id_pregunta="P-04",
                texto=(
                    f"En tu rubro el MTPE registra accidentes graves por '{top_acc}'. "
                    "¿Alguna vez alguien tuvo un susto o casi accidente por este motivo en tu local?"
                ),
                causa_mtpe_relacionada=f"MTPE Accidentes Mortales: {top_acc}",
                categoria_sst="General",
            )
        )

    top_enf = (
        resumen.top_enfermedades[0].nombre
        if resumen.top_enfermedades
        else "RUIDO O POSTURAS FORZADAS"
    )
    preguntas.append(
        PreguntaEntrevistaMTPE(
            id_pregunta="P-05",
            texto=(
                f"En tu sector se notifican casos de '{top_enf}'. "
                "¿Al terminar el día tu personal se queja de zumbido de oídos, dolor de espalda, calor o picazón?"
            ),
            causa_mtpe_relacionada=f"MTPE Enfermedades Ocupacionales: {top_enf}",
            categoria_sst="Ergonomía",
        )
    )
    return preguntas


@app.post("/api/entrevista-mtpe/evaluar", response_model=ReporteAuditoria)
async def evaluar_entrevista_mtpe(
    payload: SolicitudEntrevistaEvaluar,
) -> ReporteAuditoria:
    """Evalúa las respuestas de la entrevista rápida MTPE y devuelve ReporteAuditoria."""
    t_total_inicio = time.perf_counter()
    resumen_mtpe = mtpe_service.consultar_siniestralidad_mtpe(
        payload.perfil.rubro_ui,
        payload.perfil.region,
    )

    t_gemini_inicio = time.perf_counter()
    try:
        respuesta_gemini, modelo_usado = await asyncio.to_thread(
            evaluar_entrevista_sst,
            perfil=payload.perfil,
            contexto_mtpe=resumen_mtpe,
            respuestas=payload.respuestas,
        )
    except GeminiServiceError as exc:
        raise _lanzar_http_gemini(exc) from exc
    t_gemini = time.perf_counter() - t_gemini_inicio

    return await _construir_reporte_auditoria(
        perfil=payload.perfil,
        respuesta_gemini=respuesta_gemini,
        resumen_mtpe=resumen_mtpe,
        modelo_usado=modelo_usado,
        origen="entrevista",
        t_gemini=t_gemini,
        t_total_inicio=t_total_inicio,
    )


@app.get("/api/alertas", response_model=list[AlertaVigia])
def listar_alertas() -> list[AlertaVigia]:
    """Devuelve las alertas de la sesión actual almacenadas en RAM."""
    return alerts_store.listar_alertas()


@app.post("/api/alertas/{id_alerta}/estado", response_model=AlertaVigia)
def actualizar_estado_alerta(
    id_alerta: str,
    payload: ActualizarEstadoAlertaRequest,
) -> AlertaVigia:
    """Actualiza el estado de una alerta en RAM (ATENDIDA o FALSA_ALARMA)."""
    alerta = alerts_store.actualizar_estado(id_alerta=id_alerta, estado=payload.estado)
    if alerta is None:
        raise HTTPException(status_code=404, detail="Alerta no encontrada en la sesión actual.")
    return alerta


@app.delete("/api/alertas")
def limpiar_alertas() -> dict[str, object]:
    """Borra todas las alertas de la sesión en RAM."""
    eliminadas = alerts_store.limpiar_sesion()
    return {"status": "ok", "eliminadas": eliminadas}


@app.post("/api/agente/consultar", response_model=RespuestaConsultaAgente)
async def consultar_agente(
    payload: SolicitudConsultaAgente,
) -> RespuestaConsultaAgente:
    """Agente Prevencionista SST autónomo con Function Calling (MTPE, RAG Ley 29783, SUNAFIL 2026)."""
    try:
        return await asyncio.to_thread(
            agent_service.consultar_agente_prevencionista,
            solicitud=payload,
        )
    except GeminiServiceError as exc:
        raise _lanzar_http_gemini(exc) from exc
