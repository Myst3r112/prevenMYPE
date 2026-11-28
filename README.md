# PrevénMYPE (MVP v1.0)

Asistente multimodal de prevención en Seguridad y Salud en el Trabajo (SST) para micro y pequeñas empresas operativas del Perú (*Build with Gemini — UPC, Eje B: Trabajo en el Perú*).

**Capacidades principales del MVP v1.0:**
- **Modo Vigía Continuo (Cámara en vivo / video de prueba):** monitoreo visual con compuerta de cambio (`64×64 px`), alertas habladas (`speechSynthesis`) y sonoras (Web Audio) escalonadas según gravedad, detección espacial `box_2d` en tiempo real y candado anti-cuota.
- **Vista Espejo Móvil (`/supervisor`):** sincronizada en memoria RAM (`Zero-PII`) cada 3 s con miniaturas JPEG, recuadros `box_2d`, vibración/voz en el celular del supervisor y botones de atención (*Ya se corrigió* / *Falsa alarma*).
- **Subir o tomar foto comprimida:** compresión automática en el navegador (`<= 1280 px`) y visor interactivo `<canvas>` con `box_2d`.
- **Carriles Inclusivos (Voz / Preguntas rápidas):** Nota de voz guiada (grabación hasta 35 s o subida de audio + foto opcional) y Entrevista rápida MTPE de 5 preguntas en español cotidiano.
- **Motor Legal y Estadístico del Perú:** RAG normativo verificado (Ley N.° 29783, D.S. N.° 005-2012-TR, R.M. N.° 085-2013-TR, D.S. N.° 019-2006-TR, Ley N.° 28806), cálculo determinista de exposición SUNAFIL 2026 (`UIT = S/ 5,500`, reducción al 30%), umbral de 20 trabajadores y borrador **Pre-IPERC** exportable a PDF/impresión y CSV (UTF-8 con BOM).

---

## Estructura del proyecto

```text
prevenmype/
├── backend/
│   ├── __init__.py
│   ├── alerts_store.py     # Almacén efímero en RAM (máx. 20 alertas, Zero-PII)
│   ├── config.py           # Constantes (UIT 2026 = 5500), rubros UI y rotación de claves
│   ├── gemini_service.py   # Cliente google-genai (imagen, audio, entrevista) en RAM
│   ├── main.py             # API FastAPI y servidor estático para / y /supervisor
│   ├── mtpe_service.py     # Consulta histórica sobre CSV oficiales del MTPE (2012–2024)
│   ├── prompts.py          # Prompts en español peruano cotidiano (visual, voz, entrevista)
│   ├── rag_service.py      # Búsqueda normativa en lote (embeddings NumPy + fallback)
│   ├── schemas.py          # Modelos Pydantic v2 estrictos
│   └── sunafil_service.py  # Cálculo determinista SUNAFIL, umbral 20 trab. y Pre-IPERC
├── frontend/
│   ├── index.html          # Flujo móvil-first en 3 pasos (Vigía, Foto, Voz/Entrevista)
│   ├── supervisor.html     # Vista espejo móvil en vivo (/supervisor)
│   ├── css/styles.css      # Accesibilidad >= 4.5:1, triple codificación y @media print
│   └── js/
│       ├── api_client.js   # Cliente HTTP y compresión de imágenes en <canvas>
│       ├── app.js          # Orquestador principal del flujo HCI
│       ├── canvas_overlay.js # Visor interactivo de coordenadas box_2d
│       ├── inclusivo_ui.js # Carriles de Nota de Voz Guiada y Entrevista MTPE
│       ├── reporte_ui.js   # Renderizado cotidiano y exportación Pre-IPERC CSV
│       ├── supervisor.js   # Polling en vivo y alertas móviles en /supervisor
│       └── vigia_camera.js # Modo Vigía Continuo (cámara/video, compuerta y alertas)
├── data/
│   ├── legal/              # base_normativa_sst.json y tabla_sunafil_2026.json
│   ├── processed/          # CSV limpios MTPE (2012–2024) y resumen_catalogos_mtpe.json
│   ├── rag/                # rag_index_sst.npz (embeddings gemini-embedding-001)
│   └── raw/                # CSV fuente originales del MTPE
├── scripts/
│   └── test_gemini_connection.py
├── tests/
│   ├── test_corte1_core.py
│   ├── test_corte2_frontend.py
│   ├── test_corte3a_vigia.py
│   └── test_corte3b_inclusivo.py
├── SPEC.md
├── requirements.txt
└── .env.example
```

---

## Requisitos y ejecución local

1. **Crear entorno virtual e instalar dependencias:**
   ```bash
   python -m venv .venv
   source .venv/bin/activate   # En Windows PowerShell: .venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   ```

2. **Configurar variables de entorno:**
   ```bash
   cp .env.example .env
   ```
   Edita `.env` y coloca tu `GEMINI_API_KEY` (y opcionalmente `GEMINI_API_KEYS` con varias claves separadas por coma para rotar cuota diaria).

3. **Probar conexión y cuota por modelo:**
   ```bash
   python scripts/test_gemini_connection.py
   ```

4. **Levantar el servidor FastAPI (PC y red local Wi-Fi):**
   ```bash
   uvicorn backend.main:app --host 0.0.0.0 --port 8000
   ```
   - Interfaz principal: `http://localhost:8000/` (o `http://<IP_LOCAL>:8000/` desde el celular).
   - Vista espejo del supervisor: `http://<IP_LOCAL>:8000/supervisor`.

5. **Ejecutar todas las pruebas automatizadas (sin consumir API):**
   ```bash
   python -m unittest discover -s tests -v
   ```

---

## Endpoints del MVP v1.0

| Ruta | Método | Descripción |
|---|---|---|
| `/` | `GET` | Interfaz web móvil-first (Paso 1, Paso 2 y Paso 3). |
| `/supervisor` | `GET` | Vista espejo móvil en vivo para el supervisor. |
| `/api/health` | `GET` | Estado de CSV MTPE, tabla SUNAFIL, índice RAG y claves Gemini. |
| `/api/catalogos` | `GET` | 6 rubros amigables, 27 regiones reales, tipos de empresa y tramos. |
| `/api/analizar-visual` | `POST` | Analiza foto o frame de Modo Vigía (`origen="foto" \| "vigia"`). |
| `/api/analizar-voz` | `POST` | Analiza nota de voz (+ foto opcional) en RAM. |
| `/api/entrevista-mtpe/preguntas` | `GET` | Devuelve 5 preguntas rápidas combinando rubro y causas MTPE. |
| `/api/entrevista-mtpe/evaluar` | `POST` | Evalúa respuestas de la entrevista MTPE y genera `ReporteAuditoria`. |
| `/api/alertas` | `GET` / `DELETE` | Lista o limpia alertas críticas de la sesión en RAM. |
| `/api/alertas/{id_alerta}/estado` | `POST` | Marca alerta como `ATENDIDA` o `FALSA_ALARMA`. |

---

## Atribuciones y Licencias de Datos (`ODC-By 1.0`)

Los datos estadísticos oficiales utilizados en PrevénMYPE provienen de la **Plataforma Nacional de Datos Abiertos del Perú (PNDA)** — **Ministerio de Trabajo y Promoción del Empleo (MTPE)** (Filas 10 y 11 del catálogo oficial de la competencia):

- **Accidentes de trabajo mortales en el Perú (2012–2024):** Ministerio de Trabajo y Promoción del Empleo (MTPE), Plataforma Nacional de Datos Abiertos del Perú (PNDA). Licencia: **ODC-By 1.0**.
- **Enfermedades ocupacionales en el Perú (2012–2024):** Ministerio de Trabajo y Promoción del Empleo (MTPE), Plataforma Nacional de Datos Abiertos del Perú (PNDA). Licencia: **ODC-By 1.0**.
- **Marco Normativo SST:** Ley N.° 29783, D.S. N.° 005-2012-TR, R.M. N.° 085-2013-TR, R.M. N.° 050-2013-TR, D.S. N.° 019-2006-TR (mod. D.S. N.° 008-2020-TR) y D.S. N.° 301-2025-EF (UIT 2026 = S/ 5,500) — Normas oficiales de acceso público del Estado Peruano.
