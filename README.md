# PrevénMYPE

Asistente preventivo de Seguridad y Salud en el Trabajo (SST) para micro y pequeñas empresas operativas del Perú (*Build with Gemini — UPC, Eje B: Trabajo en el Perú*).

En este **Corte 1** se implementa la arquitectura base del repositorio, la especificación congelada (`SPEC.md`) y el **Backend Núcleo modular** en FastAPI para análisis visual con detección espacial (`box_2d`), contexto epidemiológico real del MTPE, citas legales verificadas (RAG local) y cálculo determinista de exposición SUNAFIL 2026.

---

## Estructura del proyecto

```text
prevenmype/
├── backend/
│   ├── __init__.py
│   ├── config.py           # Constantes (UIT 2026 = 5500), rubros UI y variables .env
│   ├── schemas.py          # Modelos Pydantic v2 estrictos
│   ├── mtpe_service.py     # Consulta histórica sobre CSV oficiales del MTPE
│   ├── sunafil_service.py  # Cálculo determinista SUNAFIL, umbral 20 trab. y Pre-IPERC
│   ├── rag_service.py      # Búsqueda normativa (embeddings NumPy + fallback determinista)
│   ├── prompts.py          # Prompt de sistema en español peruano cotidiano
│   ├── gemini_service.py   # Cliente google-genai en RAM (Zero-PII) + Structured Outputs
│   └── main.py             # API FastAPI (/api/health, /api/catalogos, /api/analizar-visual)
├── data/
│   ├── legal/              # base_normativa_sst.json, tabla_sunafil_2026.json, Ley 29783 PDF
│   ├── processed/          # CSV limpios MTPE (2012-2024) y resumen_catalogos_mtpe.json
│   ├── rag/                # rag_index_sst.npz (embeddings gemini-embedding-001)
│   └── raw/                # CSV fuente originales del MTPE
├── scripts/
│   └── test_gemini_connection.py
├── tests/
│   └── test_corte1_core.py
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
   Edita `.env` y coloca tu `GEMINI_API_KEY`. Por defecto se usa `GEMINI_MODEL=gemini-4-hydrogen` (reemplazo vigente de los modelos legados `gemini-2.5-*`) y `GEMINI_EMBEDDING_MODEL=gemini-embedding-001`.

3. **Probar conexión con Gemini (opcional pero recomendado):**
   ```bash
   python scripts/test_gemini_connection.py
   ```

4. **Levantar el servidor FastAPI:**
   ```bash
   uvicorn backend.main:app --reload --port 8000
   ```

5. **Endpoints disponibles en Corte 1:**
   - `GET /api/health` — Verifica estado de CSV del MTPE, tabla SUNAFIL 2026, índice RAG y configuración de `GEMINI_API_KEY`.
   - `GET /api/catalogos` — Devuelve los 6 rubros amigables (con sus 3 preguntas disparadoras), regiones reales del MTPE, tipos de empresa y tramos de trabajadores.
   - `POST /api/analizar-visual` — Recibe una imagen (`multipart/form-data`) más `rubro_ui`, `region`, `tipo_empresa` y `tramo_trabajadores`, procesa la imagen solo en RAM y retorna `ReporteAuditoria` ordenado por `Severidad -> Costo`.

6. **Ejecutar pruebas unitarias (sin consumir API):**
   ```bash
   python -m unittest discover -s tests -v
   ```

---

## Atribuciones y Licencias de Datos (`ODC-By 1.0`)

- **Accidentes de trabajo mortales en el Perú (2012–2024):** Ministerio de Trabajo y Promoción del Empleo (MTPE), Plataforma Nacional de Datos Abiertos del Perú (PNDA). Licencia: **ODC-By 1.0**.
- **Enfermedades ocupacionales en el Perú (2012–2024):** Ministerio de Trabajo y Promoción del Empleo (MTPE), Plataforma Nacional de Datos Abiertos del Perú (PNDA). Licencia: **ODC-By 1.0**.
- **Marco Normativo SST:** Ley N.° 29783, D.S. N.° 005-2012-TR, R.M. N.° 085-2013-TR, R.M. N.° 050-2013-TR, D.S. N.° 019-2006-TR (mod. D.S. N.° 008-2020-TR) y D.S. N.° 301-2025-EF (UIT 2026 = S/ 5,500) — Normas oficiales de acceso público del Estado Peruano.
