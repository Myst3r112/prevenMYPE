# Especificación Congelada — PrevénMYPE

**Contexto:** Hackatón *Build with Gemini (UPC — Eje B: Trabajo en el Perú)*  
**Objetivo:** Ayudar a micro y pequeñas empresas (MYPE) operativas en el Perú a identificar riesgos visibles en su espacio de trabajo, comprender qué obligaciones reales aplican según su tamaño y priorizar correcciones ordenadas por riesgo legal y costo de implementación.

---

## 1. Segmento y Reglas Normativas del Perú

### 1.1 Tipos de empresa y tramos de trabajadores
- **Tipos de empresa (`tipo_empresa`):**
  - `micro_remype`: Microempresa inscrita en REMYPE.
  - `pequena_remype`: Pequeña empresa inscrita en REMYPE.
  - `no_mype`: Empresa no inscrita en REMYPE o fuera del régimen MYPE.
- **Tramos de trabajadores (`tramo_trabajadores`):**
  - `1-10`
  - `11-19`
  - `20-50`
  - `51+`

### 1.2 Umbral legal de 20 trabajadores (Ley N.° 29783)
- **Menos de 20 trabajadores (`1-10`, `11-19`):**
  - Órgano SST: **Supervisor de Seguridad y Salud en el Trabajo** elegido por los trabajadores (Arts. 29 y 30, Ley N.° 29783).
  - RISST: **No obligatorio** (`requiere_risst = false`, Art. 34, Ley N.° 29783).
- **20 o más trabajadores (`20-50`, `51+`):**
  - Órgano SST: **Comité de Seguridad y Salud en el Trabajo paritario** (Arts. 29 y 30, Ley N.° 29783).
  - RISST: **Obligatorio** (`requiere_risst = true`, Art. 34, Ley N.° 29783).

### 1.3 Registros simplificados y multas SUNAFIL 2026
- **Sistema simplificado R.M. N.° 085-2013-TR:**
  - `micro_remype`: **3 registros** simplificados obligatorios (Anexo 2).
  - `pequena_remype`: **5 registros** simplificados obligatorios (Anexo 3).
  - `no_mype`: **8 registros** del régimen general (D.S. N.° 005-2012-TR, Art. 33).
- **Valor de la UIT 2026:** `S/ 5,500` (D.S. N.° 301-2025-EF).
- **Escalas de multas:** D.S. N.° 019-2006-TR (mod. D.S. N.° 008-2020-TR, Art. 48) en `data/legal/tabla_sunafil_2026.json`.
- **Reducción por subsanación temprana:** reducción al **30%** del monto propuesto (ahorro del 70%) según Art. 40 de la Ley N.° 28806.
- **Alerta No MYPE / Mortalidad:** si la empresa no está inscrita en REMYPE o si el riesgo deriva en accidente mortal o incapacidad permanente, aplica la escala No MYPE (hasta 52.53 UIT = S/ 288,915).

---

## 2. Modos de Operación

### 2.1 Modo Vigía Continuo + Espejo `/supervisor` (Corte 2)
- Captura periódica o bajo demanda desde cámara del local para monitorear condiciones físicas del espacio de trabajo.
- Vista espejo `/supervisor` pensada para el dueño, encargado o Supervisor/Comité SST, mostrando alertas priorizadas y cajas delimitadoras (`box_2d` en escala `0-1000`).

### 2.2 Modo Inclusivo de 3 Carriles
1. **Carril 1 — Foto / Visual (`POST /api/analizar-visual`):** análisis de fotografía del área de trabajo con detección visual (`box_2d`) y nivel de certeza `CONFIRMADO_VISUAL`.
2. **Carril 2 — Audio Guiado:** 3 preguntas disparadoras en español cotidiano por cada rubro para capturar riesgos que la cámara no ve (ruido, vapores, cargas, horarios).
3. **Carril 3 — Entrevista MTPE:** contraste directo con causas reales de accidentes mortales y enfermedades ocupacionales notificadas al MTPE en el rubro y región del negocio.

---

## 3. Reglas HCI y de Seguridad Obligatorias

1. **Lenguaje simple sin jerga:** hablar en español peruano cotidiano para un dueño o trabajador de MYPE; evitar siglas sin explicación o tecnicismos burocráticos en los mensajes principales.
2. **Orden estricto `Severidad -> Costo`:**
   - Severidad descendente: `MUY_GRAVE` > `GRAVE` > `LEVE`.
   - A igual severidad, costo ascendente: `CERO_INMEDIATO` < `BAJO_MENOR_150` < `MEDIO_150_600` < `INVERSION_MAYOR_600`.
3. **Contraste visual >= 4.5:1:** toda la interfaz (Corte 2) debe cumplir WCAG AA (>= 4.5:1) para uso en talleres, cocinas o bodegas con poca luz o pantallas económicas.
4. **Cero falsa seguridad:**
   - Prohibido usar la palabra **"Cumples"** o certificar cumplimiento legal.
   - Si la foto está oscura, borrosa o tapada, marcar `calidad_imagen: "INSUFICIENTE"`, no inventar peligros ni devolver `box_2d`.
   - Incluir siempre `aviso_limites` (la IA visual NO evalúa gases invisibles, decibeles de ruido, capacitaciones ni documentación) y `nota_metodologica_mtpe` (notificaciones oficiales de eventos mortales y enfermedades ocupacionales 2012–2024).
5. **Procesamiento efímero Zero-PII:**
   - Las imágenes se leen y procesan exclusivamente en memoria RAM (`bytes` / `BytesIO`) y nunca se guardan en disco.
   - El análisis se centra únicamente en el **espacio físico y equipos**, sin identificar, juzgar ni evaluar personas.

---

## 4. Arquitectura por Cortes Verticales

### Corte 1 — Backend Núcleo Modular [Completado]
- `backend/config.py`: configuración, rutas, `UIT_2026 = 5500`, los 6 rubros UI, sus 3 preguntas disparadoras y rotación multi-clave.
- `backend/schemas.py`: contratos Pydantic v2 estrictos (`PerfilMYPE`, `HallazgoGemini`, `HallazgoEnriquecido`, `CitaLegal`, `ResumenMTPE`, `SimulacionSunafil`, `ObligacionesMYPE`, `FilaPreIPERC`, `ReporteAuditoria`, `AlertaVigia`, `SolicitudEntrevistaEvaluar`).
- `backend/mtpe_service.py`: consulta en memoria sobre los CSV limpios del MTPE usando las columnas reales (`ACTIVIDAD_ECONÓMICA`, `REGIÓN`, `V_DESFORMA`, `V_DESAGENTE`, `TIPO_DE_ENFERMEDAD`).
- `backend/sunafil_service.py`: cálculo 100% determinista de exposición en UIT/Soles, reducción al 30%, umbral de 20 trabajadores, registros MYPE y Pre-IPERC.
- `backend/rag_service.py`: recuperación legal verificada en lote sobre `data/legal/base_normativa_sst.json` + `data/rag/rag_index_sst.npz` con fallback determinista.
- `backend/prompts.py` y `backend/gemini_service.py`: análisis multimodal (imagen, audio y entrevista) con `google-genai` y Structured Outputs en RAM.
- `backend/main.py`: FastAPI con `GET /api/health`, `GET /api/catalogos`, `POST /api/analizar-visual`, `POST /api/analizar-voz`, `GET /api/entrevista-mtpe/preguntas`, `POST /api/entrevista-mtpe/evaluar` y endpoints de alertas.

### Corte 2 — Frontend Móvil HCI [Completado]
- Interfaz móvil-first accesible (contraste >= 4.5:1, botones >= 48 px, barra sticky inferior), compresión en navegador (`<canvas>`), visor interactivo `box_2d`, lenguaje cotidiano peruano y exportación Pre-IPERC (PDF/impresión y CSV UTF-8 BOM).

### Corte 3A — Modo Vigía Continuo y Espejo `/supervisor` [Completado]
- `backend/alerts_store.py`: almacén efímero en RAM (máx. 20 alertas, Zero-PII).
- `frontend/js/vigia_camera.js`: cámara en vivo o video de prueba en bucle, compuerta `64×64 px`, candado *in-flight*, freno automático ante `429`, overlay en tiempo real y alertas habladas/sonoras escalonadas.
- `frontend/supervisor.html` y `frontend/js/supervisor.js`: vista espejo móvil sincronizada cada 3 s con vibración, voz y captura con `box_2d`.

### Corte 3B — Carriles Inclusivos (Voz Guiada + Entrevista MTPE) [Completado]
- `frontend/js/inclusivo_ui.js`: grabación de nota de voz (`MediaRecorder` máx. 35 s) o subida de audio + foto opcional, y entrevista rápida MTPE de 5 preguntas con botones de 1 toque.
