"""Almacén efímero en memoria RAM para alertas del Modo Vigía (Zero-PII, nunca escribe en disco)."""

from __future__ import annotations

import base64
import io
import threading
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Literal

from PIL import Image

from backend.schemas import (
    AlertaVigia,
    GravedadAlerta,
    HallazgoEnriquecido,
    PerfilMYPE,
    ResumenMTPE,
    SimulacionSunafil,
)

MAX_ALERTAS_SESION = 20

_lock = threading.Lock()
_alertas: deque[AlertaVigia] = deque(maxlen=MAX_ALERTAS_SESION)


def crear_miniatura_base64(image_bytes: bytes, max_side: int = 640, quality: int = 75) -> str:
    """Genera una miniatura JPEG comprimida en base64 usando solo memoria RAM."""
    with Image.open(io.BytesIO(image_bytes)) as img:
        rgb = img.convert("RGB")
        rgb.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        rgb.save(out, format="JPEG", quality=quality, optimize=True)
        return base64.b64encode(out.getvalue()).decode("ascii")


def registrar_alerta(
    perfil: PerfilMYPE,
    hallazgos_criticos: list[HallazgoEnriquecido],
    snapshot_base64: str,
    resumen_mtpe: ResumenMTPE,
    simulacion_sunafil: SimulacionSunafil,
    camara_id: str = "CAM 01",
) -> AlertaVigia:
    """Registra una alerta crítica (MUY_GRAVE o GRAVE) en RAM al inicio del historial."""
    if not hallazgos_criticos:
        raise ValueError("Se requiere al menos un hallazgo crítico para registrar alerta.")

    gravedad_maxima: GravedadAlerta = (
        "MUY_GRAVE"
        if any(h.gravedad_sunafil == "MUY_GRAVE" for h in hallazgos_criticos)
        else "GRAVE"
    )
    alerta = AlertaVigia(
        id_alerta=f"AL-{uuid.uuid4().hex[:8].upper()}",
        camara_id=camara_id.strip() or "CAM 01",
        timestamp_iso=datetime.now(timezone.utc).isoformat(),
        perfil=perfil,
        gravedad_maxima=gravedad_maxima,
        hallazgos_criticos=hallazgos_criticos,
        snapshot_base64=snapshot_base64,
        estado="ACTIVA",
        resumen_mtpe=resumen_mtpe,
        simulacion_sunafil=simulacion_sunafil,
    )
    with _lock:
        _alertas.appendleft(alerta)
    return alerta


def listar_alertas() -> list[AlertaVigia]:
    """Devuelve las alertas en RAM ordenadas de más reciente a más antigua."""
    with _lock:
        return [alerta.model_copy(deep=True) for alerta in _alertas]


def actualizar_estado(
    id_alerta: str,
    estado: Literal["ATENDIDA", "FALSA_ALARMA"],
) -> AlertaVigia | None:
    """Actualiza el estado humano de una alerta existente en RAM."""
    with _lock:
        for idx, alerta in enumerate(_alertas):
            if alerta.id_alerta == id_alerta:
                actualizada = alerta.model_copy(update={"estado": estado})
                _alertas[idx] = actualizada
                return actualizada.model_copy(deep=True)
    return None


def limpiar_sesion() -> int:
    """Elimina todas las alertas de la sesión actual en RAM."""
    with _lock:
        cantidad = len(_alertas)
        _alertas.clear()
        return cantidad
