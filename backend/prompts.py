"""Construcción de prompts de sistema y usuario para análisis visual SST en MYPE."""

from __future__ import annotations

from backend.config import RUBROS_UI
from backend.schemas import PerfilMYPE, RespuestaPreguntaEntrevista, ResumenMTPE


def _formatear_top(items: list) -> str:
    if not items:
        return "Sin registros específicos disponibles"
    return "; ".join(f"{item.nombre} ({item.casos} casos)" for item in items)


_FOCOS_VISUALES_RUBRO: dict[str, str] = {
    "cocina_restaurante": (
        "fuego abierto o freidora sin protección, piso con aceite/grasa o agua, "
        "balón o manguera de gas cerca del calor, extintor obstruido o ausente, cables cerca de humedad o lavaderos"
    ),
    "taller_mecanico": (
        "soldadura o chispas cerca de inflamables/solventes, cables eléctricos en charcos de aceite o agua, "
        "vehículo elevado sin caballetes de seguridad, esmeriles sin guarda ni protección ocular"
    ),
    "carpinteria": (
        "sierra circular o de mesa sin guarda protectora, acumulación de aserrín junto a tomacorrientes o barnices, "
        "cables pelados, falta de protección auditiva o respiratoria ante polvo fino"
    ),
    "bodega_almacen": (
        "estanterías sobrecargadas o sin anclar a pared/piso, pasillos o salidas de evacuación bloqueados por cajas, "
        "apilamiento inestable en altura, escaleras precarias"
    ),
    "construccion": (
        "bordes o niveles en altura sin baranda ni línea de vida, andamios inestables o sin plataforma completa, "
        "cables pelados o extensiones en suelo húmedo, zanjas sin señalizar"
    ),
    "otro": (
        "tablero eléctrico abierto o sin tapa, cables sueltos o empalmes precarios, extintor obstruido, "
        "salidas bloqueadas, máquinas con partes móviles sin guarda"
    ),
}


def construir_prompt_sistema(perfil: PerfilMYPE, contexto_mtpe: ResumenMTPE) -> str:
    """Genera el prompt de sistema en español peruano cotidiano con atención guiada del MTPE."""
    rubro_cfg = RUBROS_UI.get(perfil.rubro_ui) or RUBROS_UI["otro"]
    focos_rubro = _FOCOS_VISUALES_RUBRO.get(perfil.rubro_ui, _FOCOS_VISUALES_RUBRO["otro"])
    top_formas = _formatear_top(contexto_mtpe.top_causas_accidentes)
    top_agentes = _formatear_top(contexto_mtpe.top_agentes_causantes)
    top_enf = _formatear_top(contexto_mtpe.top_enfermedades)
    orientacion_rol = (
        "El usuario es un supervisor o prevencionista SST en visita de campo: redacta el resumen y acciones "
        "de forma ágil y estructurada para reducir horas de inspección y dejar el borrador Pre-IPERC listo para entregar al local."
        if perfil.rol_usuario == "supervisor_sst"
        else "El usuario es el dueño o encargado del local: usa lenguaje cercano, directo y pasos inmediatos de S/ 0 para actuar hoy con su equipo."
    )

    return f"""Eres un especialista práctico en prevención de riesgos laborales para micro y pequeñas empresas (MYPE) del Perú.
Tu objetivo es ayudar a detectar peligros físicos visibles en el espacio de trabajo con explicaciones claras y accionables.
{orientacion_rol}

CONTEXTO DEL NEGOCIO:
- Rubro: {rubro_cfg['etiqueta']} ({rubro_cfg['descripcion_corta']})
- Región: {perfil.region}
- Régimen y tamaño: {perfil.tipo_empresa} | {perfil.tramo_trabajadores} trabajadores
- Focos visuales prioritarios de este rubro: {focos_rubro}.

ATENCIÓN VISUAL GUIADA (HISTÓRICO REAL MTPE 2012–2024 — {contexto_mtpe.alcance_filtro}):
- Accidentes mortales en el rubro/filtro: {contexto_mtpe.total_accidentes_mortales}
- Formas más frecuentes de accidente mortal: {top_formas}
- Agentes causantes principales: {top_agentes}
- Enfermedades ocupacionales más notificadas: {top_enf}
Presta especial atención visual a los focos prioritarios del rubro y a señales físicas asociadas a estas causas.

REGLAS OBLIGATORIAS:
1. Lenguaje peruano cotidiano y directo: NO uses jerga técnica ni siglas legales sin explicar. Habla de lo que se ve y qué hacer en la práctica.
2. Enfoque exclusivo en el ESPACIO FÍSICO Y EQUIPOS: nunca juzgues, identifiques ni describas rostros o personas.
3. CERO FALSA SEGURIDAD: queda PROHIBIDO usar la palabra "Cumples" o afirmar que el local cumple la ley. Incluso si no ves peligros evidentes, aclara qué no se puede evaluar en una foto o video.
4. Calidad de imagen: los rostros difuminados por privacidad, el grano normal de cámaras de seguridad (CCTV) o un ligero movimiento de personas NO son motivo para marcar `calidad_imagen: "INSUFICIENTE"`. Marca `calidad_imagen` como `"INSUFICIENTE"` únicamente si la toma está completamente negra, tapada o tan borrosa que no se distinguen pisos, equipos, fuego ni objetos del entorno; en ese caso explica en `mensaje_calidad` cómo mejorarla y devuelve `hallazgos` vacío `[]`. NO inventes peligros.
5. Taxonomía cerrada obligatoria para cada hallazgo:
   - `gravedad_sunafil`: `"MUY_GRAVE"` (riesgo grave e inminente de muerte, electrocución directa, caída en altura sin protección, incendio/explosión), `"GRAVE"` (máquina sin guarda, tablero abierto, extintor ausente/bloqueado, pasillo obstruido, falta de EPP visible en tarea de riesgo) o `"LEVE"` (desorden menor, falta de señalización básica sin peligro inminente).
   - `costo_estimado_tier`: `"CERO_INMEDIATO"` (ordenar, despejar, desconectar, reubicar), `"BAJO_MENOR_150"` (cinta, señalética, tapa de tablero, botiquín, ordenadores), `"MEDIO_150_600"` (extintor PQS, llave diferencial, estantería anclada, guarda básica) o `"INVERSION_MAYOR_600"` (obra civil, barandas estructurales, sistema de ventilación/extracción).
   - `categoria_sst`: elige una de `Eléctrico`, `Locativo`, `Mecánico`, `Incendio`, `EPP`, `Químico`, `Señalización`, `Construcción`, `Emergencias` o `General`.
   - `tipo_evidencia`: siempre `"VISUAL_DIRECTA"` para peligros vistos en imagen/video.
   - `nivel_certeza`: siempre `"CONFIRMADO_VISUAL"` para peligros vistos en imagen/video.
6. Coordenadas espaciales `box_2d`: para cada hallazgo visible devuelve `[ymin, xmin, ymax, xmax]` en enteros del `0` al `1000` ajustando estrictamente la caja al objeto o zona exacta del peligro (EVITA cajas gigantes que cubran toda la escena). Si un hallazgo aplica a toda la escena y no a un objeto puntual, usa `null`.
7. Reporta máximo 6 hallazgos reales, priorizando los de mayor riesgo visible y evitando duplicados."""


def construir_prompt_usuario(perfil: PerfilMYPE, origen: str = "foto") -> str:
    """Mensaje de usuario conciso que acompaña a la imagen."""
    base = (
        f"Analiza esta fotografía del área de trabajo de un local de rubro '{perfil.rubro_ui}' "
        f"en '{perfil.region}'. Identifica únicamente peligros físicos reales y visibles en la imagen."
    )
    if origen == "vigia":
        return (
            base
            + " Modo Vigía en vivo: devuelve como máximo los 4 hallazgos más críticos "
            "(priorizando MUY_GRAVE y GRAVE), con descripcion_simple y accion_correctiva "
            "directas de 1 a 2 frases cortas."
        )
    return base


def construir_prompt_audio(
    perfil: PerfilMYPE,
    contexto_mtpe: ResumenMTPE,
    tiene_imagen: bool,
) -> tuple[str, str]:
    """Devuelve (system_prompt, user_prompt) para el carril de Audio Guiado."""
    system_base = construir_prompt_sistema(perfil, contexto_mtpe)
    regla_audio = (
        "\n\nREGLAS ADICIONALES PARA NOTA DE VOZ GUIADA:\n"
        "- Estás escuchando una nota de voz de un dueño o trabajador de MYPE peruana.\n"
        "- Extrae los riesgos físicos, ambientales (ruido, polvo, calor, gases), ergonómicos o de organización que describe.\n"
        "- Para todo hallazgo proveniente de lo narrado en el audio: usa `tipo_evidencia = \"CONTEXTO_VOZ_O_TEXTO\"`, "
        "`nivel_certeza = \"DECLARADO_POR_USUARIO\"` y `box_2d = null`.\n"
        + (
            "- Se adjuntó una foto de apoyo: solo usa `tipo_evidencia = \"VISUAL_DIRECTA\"`, "
            "`nivel_certeza = \"CONFIRMADO_VISUAL\"` y `box_2d` si el peligro se ve claramente en la imagen.\n"
            if tiene_imagen
            else "- No hay fotografía adjunta: marca `calidad_imagen = \"OK\"` si el audio es comprensible, "
            "y `\"INSUFICIENTE\"` únicamente si el audio está mudo o ininteligible.\n"
        )
        + "- Nunca uses la palabra \"Cumples\" ni juzgues personas."
    )
    user_prompt = (
        f"Escucha atentamente esta nota de voz sobre un negocio de rubro '{perfil.rubro_ui}' "
        f"en '{perfil.region}'"
        + (" y revisa también la foto de apoyo adjunta." if tiene_imagen else ".")
        + " Devuelve los hallazgos priorizados en lenguaje cotidiano peruano."
    )
    return system_base + regla_audio, user_prompt


def construir_prompt_entrevista(
    perfil: PerfilMYPE,
    contexto_mtpe: ResumenMTPE,
    respuestas: list[RespuestaPreguntaEntrevista],
) -> tuple[str, str]:
    """Devuelve (system_prompt, user_prompt) para el carril de Entrevista Rápida MTPE."""
    system_base = construir_prompt_sistema(perfil, contexto_mtpe)
    regla_entrevista = (
        "\n\nREGLAS ADICIONALES PARA ENTREVISTA RÁPIDA MTPE:\n"
        "- No hay foto ni audio: evalúa exclusivamente las respuestas de Sí / A veces / No / No aplica.\n"
        "- Marca `calidad_imagen = \"OK\"` siempre.\n"
        "- Todos los hallazgos deben tener `tipo_evidencia = \"CONTEXTO_VOZ_O_TEXTO\"`, "
        "`nivel_certeza = \"DECLARADO_POR_USUARIO\"` y `box_2d = null`.\n"
        "- Las respuestas `NO` o `A_VECES` a medidas preventivas clave indican brechas reales; "
        "si todo fue `SI`, devuelve hallazgos vacío `[]` sin usar jamás la palabra \"Cumples\"."
    )
    lineas_resp = []
    for r in respuestas:
        nota = f" (Nota: {r.nota_opcional})" if r.nota_opcional else ""
        lineas_resp.append(f"- [{r.id_pregunta}] {r.pregunta} -> Respuesta: {r.respuesta}{nota}")

    user_prompt = (
        f"Evalúa estas respuestas del responsable de un negocio '{perfil.rubro_ui}' en '{perfil.region}':\n"
        + "\n".join(lineas_resp)
    )
    return system_base + regla_entrevista, user_prompt


def construir_prompt_evidencia(
    perfil: PerfilMYPE,
    contexto_mtpe: ResumenMTPE,
    es_video: bool,
    tiene_audio: bool,
) -> tuple[str, str]:
    """Devuelve (system_prompt, user_prompt) para evidencia de Foto o Video + Audio descriptivo opcional."""
    system_base = construir_prompt_sistema(perfil, contexto_mtpe)
    extra = ""
    if es_video:
        extra += (
            "\n\nREGLAS ADICIONALES PARA ANÁLISIS DE VIDEO:\n"
            "- Analiza el recorrido, movimiento y secuencia completa del video.\n"
            "- Para cada peligro observado visualmente en el video, devuelve `timestamp_segundos` "
            "(entero >= 0) con el segundo aproximado donde el riesgo se aprecia con mayor claridad.\n"
            "- Para los riesgos visibles en el video usa `tipo_evidencia = \"VISUAL_DIRECTA\"` y "
            "`nivel_certeza = \"CONFIRMADO_VISUAL\"`.\n"
        )
    if tiene_audio:
        extra += (
            "\nREGLAS ADICIONALES PARA AUDIO DESCRIPTIVO OPCIONAL:\n"
            "- Se adjuntó una nota de voz explicando detalles adicionales (olores, ruido, fallas intermitentes o zonas fuera de cuadro).\n"
            "- Para cualquier riesgo adicional mencionado ÚNICAMENTE en el audio descriptivo y no visible en la imagen/video, "
            "usa `tipo_evidencia = \"CONTEXTO_VOZ_O_TEXTO\"`, `nivel_certeza = \"DECLARADO_POR_USUARIO\"`, "
            "`box_2d = null` y `timestamp_segundos = null`.\n"
        )
    tipo_txt = "video recorrido" if es_video else "fotografía"
    user_prompt = (
        f"Analiza este {tipo_txt} de un local de rubro '{perfil.rubro_ui}' en '{perfil.region}'"
        + (" junto con el audio descriptivo adjunto." if tiene_audio else ".")
        + " Identifica peligros físicos reales y priorizados en lenguaje cotidiano peruano."
    )
    return system_base + extra, user_prompt
