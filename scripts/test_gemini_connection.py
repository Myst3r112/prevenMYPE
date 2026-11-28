"""Script de verificación de conexión y latencia con Gemini Structured Outputs."""

from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

from dotenv import load_dotenv
from google import genai
from google.genai import types
from pydantic import BaseModel

ROOT_DIR = Path(__file__).resolve().parent.parent
MODELOS_A_PROBAR = [
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-2.5-flash",
]


class PruebaConexionSchema(BaseModel):
    """Esquema mínimo para validar Structured Outputs."""

    estado: str
    mensaje_breve: str
    nivel_riesgo_ejemplo: str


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
        resumen_error = str(exc).splitlines()[0][:140]
        return "ERROR", latencia, resumen_error


def main() -> int:
    """Lee .env y prueba los modelos configurados."""
    load_dotenv(ROOT_DIR / ".env")
    api_key = os.getenv("GEMINI_API_KEY", "").strip()

    if not api_key or api_key == "tu_clave_aqui":
        print("ERROR: Configura una GEMINI_API_KEY válida en .env antes de ejecutar esta prueba.")
        return 1

    client = genai.Client(api_key=api_key)
    print(f"{'Modelo':<22} {'Estado':<8} {'Latencia':<10} Detalle")
    print("-" * 80)

    exitos = 0
    for modelo in MODELOS_A_PROBAR:
        estado, latencia, detalle = probar_modelo(client, modelo)
        if estado == "OK":
            exitos += 1
        print(f"{modelo:<22} {estado:<8} {latencia:>6.2f}s    {detalle}")

    return 0 if exitos > 0 else 2


if __name__ == "__main__":
    sys.exit(main())
