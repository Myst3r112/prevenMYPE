"""Script de verificación de conexión, cuota y latencia por clave y modelo Gemini."""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

from google import genai
from google.genai import types
from pydantic import BaseModel

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backend.config import get_gemini_api_keys  # noqa: E402

MODELOS_A_PROBAR = [
    "gemini-4-hydrogen",
    "gemini-4-neon",
    "gemini-3.7-flash",
    "gemini-3.6-flash",
    "gemini-4-argon",
    "gemini-3.8-flash",
]


class PruebaConexionSchema(BaseModel):
    """Esquema mínimo para validar Structured Outputs."""

    estado: str
    mensaje_breve: str
    nivel_riesgo_ejemplo: str


def _clasificar_estado(exc: Exception) -> str:
    msg = str(exc).upper()
    if "429" in msg or "RESOURCE_EXHAUSTED" in msg:
        return "429"
    if "503" in msg or "UNAVAILABLE" in msg:
        return "503"
    if "404" in msg or "NOT_FOUND" in msg:
        return "404"
    return "ERROR"


def probar_modelo(client: genai.Client, modelo: str) -> tuple[str, float, str]:
    """Ejecuta una llamada mínima JSON estructurada y devuelve (estado, latencia_s, detalle)."""
    inicio = time.perf_counter()
    try:
        response = client.models.generate_content(
            model=modelo,
            contents=(
                "Responde en español cotidiano con estado='OK', "
                "un mensaje_breve de prevención en taller de máximo 8 palabras "
                "y nivel_riesgo_ejemplo='GRAVE'."
            ),
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_json_schema=PruebaConexionSchema.model_json_schema(),
                temperature=0.0,
            ),
        )
        latencia = time.perf_counter() - inicio
        data = PruebaConexionSchema.model_validate(json.loads(response.text or "{}"))
        return "OK", latencia, f"{data.estado} | {data.mensaje_breve}"
    except Exception as exc:
        latencia = time.perf_counter() - inicio
        estado = _clasificar_estado(exc)
        resumen_error = str(exc).splitlines()[0][:100]
        return estado, latencia, resumen_error


def main() -> int:
    """Lee .env y prueba cada clave configurada contra todos los modelos."""
    claves = get_gemini_api_keys()
    if not claves:
        print("ERROR: Configura GEMINI_API_KEY o GEMINI_API_KEYS válida(s) en .env.")
        return 1

    print(f"{'Clave #':<9} {'Modelo':<20} {'Estado':<8} {'Latencia':<10} Detalle")
    print("-" * 90)

    exitos = 0
    for idx, clave in enumerate(claves, start=1):
        client = genai.Client(api_key=clave)
        for modelo in MODELOS_A_PROBAR:
            estado, latencia, detalle = probar_modelo(client, modelo)
            if estado == "OK":
                exitos += 1
            print(f"Clave #{idx:<2} {modelo:<20} {estado:<8} {latencia:>6.2f}s    {detalle}")

    return 0 if exitos > 0 else 2


if __name__ == "__main__":
    sys.exit(main())
