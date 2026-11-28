"""Modelos Pydantic v2 estrictos para PrevénMYPE."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator

RubroUI = Literal[
    "taller_mecanico",
    "carpinteria",
    "cocina_restaurante",
    "bodega_almacen",
    "construccion",
    "otro",
]
TipoEmpresa = Literal["micro_remype", "pequena_remype", "no_mype"]
TramoTrabajadores = Literal["1-10", "11-19", "20-50", "51+"]
GravedadSunafil = Literal["MUY_GRAVE", "GRAVE", "LEVE"]
CostoTier = Literal[
    "CERO_INMEDIATO",
    "BAJO_MENOR_150",
    "MEDIO_150_600",
    "INVERSION_MAYOR_600",
]
TipoEvidencia = Literal["VISUAL_DIRECTA", "CONTEXTO_VOZ_O_TEXTO"]
NivelCerteza = Literal["CONFIRMADO_VISUAL", "DECLARADO_POR_USUARIO"]
CalidadImagen = Literal["OK", "INSUFICIENTE"]
RolUsuario = Literal["dueno_mype", "supervisor_sst"]


class PerfilMYPE(BaseModel):
    """Perfil operativo del negocio evaluado."""

    rubro_ui: RubroUI
    region: str = Field(min_length=1, max_length=80)
    tipo_empresa: TipoEmpresa
    tramo_trabajadores: TramoTrabajadores
    rol_usuario: RolUsuario = "dueno_mype"


class HallazgoGemini(BaseModel):
    """Hallazgo individual estructurado devuelto por el análisis visual."""

    titulo: str = Field(min_length=3, max_length=140)
    descripcion_simple: str = Field(min_length=5, max_length=450)
    accion_correctiva: str = Field(min_length=5, max_length=450)
    categoria_sst: str = Field(min_length=2, max_length=60)
    gravedad_sunafil: GravedadSunafil
    costo_estimado_tier: CostoTier
    tipo_evidencia: TipoEvidencia = "VISUAL_DIRECTA"
    nivel_certeza: NivelCerteza = "CONFIRMADO_VISUAL"
    box_2d: list[int] | None = Field(
        default=None,
        description="Coordenadas normalizadas [ymin, xmin, ymax, xmax] en escala 0-1000.",
    )
    timestamp_segundos: int | None = Field(
        default=None,
        ge=0,
        description="Segundo aproximado del video donde se observa el riesgo.",
    )

    @field_validator("timestamp_segundos", mode="before")
    @classmethod
    def validar_timestamp_segundos(cls, value: object) -> int | None:
        """Normaliza segundos aproximados de video a entero >= 0."""
        if value is None or value == "":
            return None
        try:
            sec = int(round(float(value)))
        except (TypeError, ValueError):
            return None
        return sec if sec >= 0 else None

    @field_validator("box_2d", mode="before")
    @classmethod
    def validar_box_2d(cls, value: object) -> list[int] | None:
        """Valida coordenadas [ymin, xmin, ymax, xmax] en escala 0-1000."""
        if value is None:
            return None
        if not isinstance(value, (list, tuple)) or len(value) != 4:
            return None
        try:
            coords = [int(round(float(v))) for v in value]
        except (TypeError, ValueError):
            return None
        ymin, xmin, ymax, xmax = coords
        if not all(0 <= c <= 1000 for c in coords):
            return None
        if ymin >= ymax or xmin >= xmax:
            return None
        return coords


class RespuestaVisualGemini(BaseModel):
    """Esquema JSON estricto que debe retornar Gemini Vision."""

    calidad_imagen: CalidadImagen
    mensaje_calidad: str = Field(min_length=3, max_length=300)
    resumen_espacio: str = Field(min_length=3, max_length=500)
    hallazgos: list[HallazgoGemini] = Field(default_factory=list)


class CitaLegal(BaseModel):
    """Artículo normativo peruano verificado desde base_normativa_sst.json."""

    id: str
    norma: str
    articulo: str
    tema: str
    texto: str
    relevancia: float | None = None


class HallazgoEnriquecido(HallazgoGemini):
    """Hallazgo priorizado y respaldado con citas legales verificadas."""

    id_hallazgo: str
    orden_prioridad: int
    citas_legales: list[CitaLegal] = Field(default_factory=list)


class CausaFrecuencia(BaseModel):
    """Par etiqueta/conteo para rankings del MTPE."""

    nombre: str
    casos: int


class ResumenMTPE(BaseModel):
    """Contexto histórico de siniestralidad del MTPE para el rubro y región."""

    rubro_ui: str
    rubro_etiqueta: str
    region_solicitada: str
    alcance_filtro: str
    total_accidentes_mortales: int
    total_enfermedades_ocupacionales: int
    top_causas_accidentes: list[CausaFrecuencia] = Field(default_factory=list)
    top_agentes_causantes: list[CausaFrecuencia] = Field(default_factory=list)
    top_enfermedades: list[CausaFrecuencia] = Field(default_factory=list)
    regiones_disponibles: list[str] = Field(default_factory=list)


class DetalleMultaGravedad(BaseModel):
    """Subtotal determinista por nivel de gravedad SUNAFIL."""

    gravedad: GravedadSunafil
    cantidad_hallazgos: int
    uit_unitaria: float
    uit_subtotal: float
    soles_subtotal: float


class SimulacionSunafil(BaseModel):
    """Cálculo determinista de exposición económica según tabla SUNAFIL 2026."""

    tipo_empresa: TipoEmpresa
    tramo_trabajadores: TramoTrabajadores
    rango_escala_aplicado: str
    uit_2026_soles: int
    total_uit: float
    total_soles: float
    factor_subsanacion_temprana: float
    monto_reducido_soles: float
    ahorro_estimado_soles: float
    aplica_alerta_no_mype: bool
    alerta_no_mype: str | None = None
    desglose: list[DetalleMultaGravedad] = Field(default_factory=list)


class ObligacionesMYPE(BaseModel):
    """Obligaciones formales SST según umbral de 20 trabajadores y REMYPE."""

    umbral_20_trabajadores_superado: bool
    organo_sst_requerido: str
    requiere_risst: bool
    registros_obligatorios_cantidad: int
    registros_obligatorios_detalle: list[str]
    norma_registros: str
    nota_legal: str


class FilaPreIPERC(BaseModel):
    """Fila estructurada para borrador inicial de matriz Pre-IPERC."""

    id_hallazgo: str
    peligro_identificado: str
    riesgo_asociado: str
    nivel_riesgo_sunafil: GravedadSunafil
    medida_control_propuesta: str
    costo_estimado_tier: CostoTier
    norma_referencia: str


class ReporteAuditoria(BaseModel):
    """Respuesta completa del análisis visual para PrevénMYPE."""

    perfil: PerfilMYPE
    calidad_imagen: CalidadImagen
    mensaje_calidad: str
    resumen_espacio: str
    hallazgos: list[HallazgoEnriquecido]
    resumen_mtpe: ResumenMTPE
    simulacion_sunafil: SimulacionSunafil
    obligaciones_mype: ObligacionesMYPE
    pre_iperc: list[FilaPreIPERC]
    aviso_limites: str
    nota_metodologica_mtpe: str
    modelo_usado: str
    id_alerta: str | None = None


EstadoAlerta = Literal["ACTIVA", "ATENDIDA", "FALSA_ALARMA"]
GravedadAlerta = Literal["MUY_GRAVE", "GRAVE"]


class AlertaVigia(BaseModel):
    """Alerta efímera en RAM emitida por el Modo Vigía Continuo."""

    id_alerta: str
    camara_id: str = "CAM 01"
    timestamp_iso: str
    perfil: PerfilMYPE
    gravedad_maxima: GravedadAlerta
    hallazgos_criticos: list[HallazgoEnriquecido]
    snapshot_base64: str
    estado: EstadoAlerta = "ACTIVA"
    resumen_mtpe: ResumenMTPE
    simulacion_sunafil: SimulacionSunafil


class ActualizarEstadoAlertaRequest(BaseModel):
    """Cambio de estado humano desde la vista principal o /supervisor."""

    estado: Literal["ATENDIDA", "FALSA_ALARMA"]


RespuestaEntrevistaValor = Literal["SI", "NO", "A_VECES", "NO_APLICA"]


class PreguntaEntrevistaMTPE(BaseModel):
    """Pregunta rápida combinando disparadores del rubro y datos reales MTPE."""

    id_pregunta: str
    texto: str
    causa_mtpe_relacionada: str
    categoria_sst: str


class RespuestaPreguntaEntrevista(BaseModel):
    """Respuesta de 1 toque a una pregunta de la entrevista MTPE."""

    id_pregunta: str = Field(min_length=1, max_length=40)
    pregunta: str = Field(min_length=5, max_length=350)
    respuesta: RespuestaEntrevistaValor
    nota_opcional: str | None = Field(default=None, max_length=300)


class SolicitudEntrevistaEvaluar(BaseModel):
    """Payload JSON para evaluar la entrevista rápida MTPE."""

    perfil: PerfilMYPE
    respuestas: list[RespuestaPreguntaEntrevista] = Field(min_length=1, max_length=15)


class MensajeChatAgente(BaseModel):
    """Turno individual de conversación con el Agente Prevencionista SST."""

    rol: Literal["usuario", "agente"]
    texto: str = Field(min_length=1, max_length=2500)


class SolicitudConsultaAgente(BaseModel):
    """Payload JSON para consultar al Agente Prevencionista con Function Calling."""

    perfil: PerfilMYPE
    pregunta: str = Field(min_length=2, max_length=1200)
    historial: list[MensajeChatAgente] = Field(default_factory=list, max_length=20)
    contexto_hallazgos: list[str] = Field(default_factory=list, max_length=20)


class RespuestaConsultaAgente(BaseModel):
    """Respuesta práctica del Agente Prevencionista con trazabilidad de herramientas."""

    respuesta: str
    herramientas_usadas: list[str] = Field(default_factory=list)
    citas_legales: list[CitaLegal] = Field(default_factory=list)
    modelo_usado: str
