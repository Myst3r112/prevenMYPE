"""Configuración central, rutas de datos, constantes legales y catálogos UI de PrevénMYPE."""

from __future__ import annotations

import os
from pathlib import Path
from typing import TypedDict

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"

ACCIDENTES_CSV_PATH = DATA_DIR / "processed" / "accidentes_mortales_clean.csv"
ENFERMEDADES_CSV_PATH = DATA_DIR / "processed" / "enfermedades_ocupacionales_clean.csv"
BASE_NORMATIVA_PATH = DATA_DIR / "legal" / "base_normativa_sst.json"
TABLA_SUNAFIL_PATH = DATA_DIR / "legal" / "tabla_sunafil_2026.json"
RAG_INDEX_PATH = DATA_DIR / "rag" / "rag_index_sst.npz"

load_dotenv(BASE_DIR / ".env")

def get_gemini_api_keys() -> list[str]:
    """Devuelve la lista ordenada y sin duplicados de claves Gemini configuradas."""
    raw_multi = os.getenv("GEMINI_API_KEYS", "")
    raw_single = os.getenv("GEMINI_API_KEY", "")
    candidatos = [k.strip() for k in raw_multi.split(",") if k.strip()]
    if raw_single.strip():
        candidatos.append(raw_single.strip())

    claves: list[str] = []
    vistas: set[str] = set()
    for clave in candidatos:
        if clave == "tu_clave_aqui" or clave in vistas:
            continue
        vistas.add(clave)
        claves.append(clave)
    return claves


_claves_iniciales = get_gemini_api_keys()
GEMINI_API_KEY: str = _claves_iniciales[0] if _claves_iniciales else ""
# Por lineamientos vigentes del SDK, el default reemplaza al modelo legado gemini-2.5-flash.
GEMINI_MODEL: str = os.getenv("GEMINI_MODEL", "gemini-4-hydrogen").strip() or "gemini-4-hydrogen"
GEMINI_VIGIA_MODEL: str = os.getenv("GEMINI_VIGIA_MODEL", "gemini-3.6-flash").strip() or GEMINI_MODEL
_raw_fallbacks = os.getenv(
    "GEMINI_FALLBACK_MODELS",
    "gemini-3.7-flash,gemini-3.6-flash,gemini-4-argon,gemini-3.8-flash",
)
GEMINI_FALLBACK_MODELS: list[str] = [
    m.strip() for m in _raw_fallbacks.split(",") if m.strip()
]
GEMINI_EMBEDDING_MODEL: str = (
    os.getenv("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001").strip() or "gemini-embedding-001"
)
GEMINI_TIMEOUT_SECONDS: int = int(os.getenv("GEMINI_TIMEOUT_SECONDS", "45"))

UIT_2026: int = 5500
UMBRAL_TRABAJADORES_COMITE: int = 20

SEVERIDAD_ORDER: dict[str, int] = {
    "MUY_GRAVE": 0,
    "GRAVE": 1,
    "LEVE": 2,
}

COSTO_ORDER: dict[str, int] = {
    "CERO_INMEDIATO": 0,
    "BAJO_MENOR_150": 1,
    "MEDIO_150_600": 2,
    "INVERSION_MAYOR_600": 3,
}

AVISO_LIMITES_ESTANDAR: str = (
    "Esta revisión visual es orientativa y se limita a condiciones físicas visibles en la foto. "
    "La IA NO puede medir ni verificar gases o vapores invisibles, decibeles de ruido, "
    "capacitaciones del personal, exámenes médicos ni documentación obligatoria."
)

NOTA_METODOLOGICA_MTPE: str = (
    "Los datos históricos provienen de notificaciones oficiales de accidentes de trabajo mortales "
    "y enfermedades ocupacionales registradas ante el MTPE (SAT 2012–2024, PNDA, licencia ODC-By 1.0). "
    "Reflejan eventos notificados y no reemplazan una inspección presencial ni un monitoreo ambiental."
)


class RubroConfig(TypedDict):
    """Definición de cada rubro amigable para UI y su mapeo al MTPE."""

    codigo: str
    etiqueta: str
    descripcion_corta: str
    preguntas_disparadoras: list[str]
    patrones_actividad_mtpe: list[str]


RUBROS_UI: dict[str, RubroConfig] = {
    "taller_mecanico": {
        "codigo": "taller_mecanico",
        "etiqueta": "Taller mecánico / automotriz",
        "descripcion_corta": "Reparación de vehículos, soldadura, gatas hidráulicas, compresores y solventes.",
        "preguntas_disparadoras": [
            "¿Usan gatas o caballetes certificados cuando trabajan debajo de un vehículo?",
            "¿Los cables de soldar, esmeriles o compresores tienen enchufes en buen estado y lejos de charcos de aceite?",
            "¿Hay ventilación abierta y mascarillas cuando pintan, lijan o usan solventes?",
        ],
        "patrones_actividad_mtpe": [
            "REP. VEHIC",
            "REPARACION DE VEHICULOS",
            "INGENIERIA MECANICA",
            "MAQUINARIA, EQUIPO",
        ],
    },
    "carpinteria": {
        "codigo": "carpinteria",
        "etiqueta": "Carpintería / mueblería",
        "descripcion_corta": "Sierras de banco, fresadoras, aserrín, barnices, lacas y trabajo continuo con ruido.",
        "preguntas_disparadoras": [
            "¿Las sierras de mesa y cortadoras mantienen su guarda protectora puesta durante el corte?",
            "¿El aserrín se barre o aspira seguido para que no se acumule junto a tomacorrientes o barnices?",
            "¿Usan protectores de oídos y mascarilla contra polvo fino al lijar o cortar?",
        ],
        "patrones_actividad_mtpe": [
            "INDUSTRIAS MANUFACTURERAS",
        ],
    },
    "cocina_restaurante": {
        "codigo": "cocina_restaurante",
        "etiqueta": "Cocina / restaurante",
        "descripcion_corta": "Balones de gas, freidoras, pisos húmedos o con grasa, cuchillos y campanas extractoras.",
        "preguntas_disparadoras": [
            "¿Los balones y mangueras de gas están asegurados fuera del calor directo y sin fugas?",
            "¿Los pisos de cocina se mantienen secos o con tapetes antideslizantes cerca del lavadero y freidora?",
            "¿Tienen un extintor vigente y accesible para fuegos de grasa o electricidad?",
        ],
        "patrones_actividad_mtpe": [
            "HOTELES Y RESTAURANTES",
        ],
    },
    "bodega_almacen": {
        "codigo": "bodega_almacen",
        "etiqueta": "Bodega / almacén / tienda",
        "descripcion_corta": "Estanterías con mercadería, pasillos de carga, escaleras de mano y tableros eléctricos.",
        "preguntas_disparadoras": [
            "¿Las estanterías altas están fijadas a la pared o piso y con las cajas pesadas abajo?",
            "¿Los pasillos y la puerta de salida están libres de cajas para salir rápido ante un sismo?",
            "¿Usan escaleras firmes con zapatas antideslizantes en lugar de pararse sobre sillas o jabas?",
        ],
        "patrones_actividad_mtpe": [
            "TRANSPORTE, ALMACENAMIENTO",
            "TRANSPORTES, ALMACENAM",
            "COMERCIO AL POR MAYOR Y AL POR MENOR",
        ],
    },
    "construccion": {
        "codigo": "construccion",
        "etiqueta": "Construcción / obra / acabados",
        "descripcion_corta": "Andamios, trabajos en altura, zanjas, amoladoras, cemento y tableros provisionales.",
        "preguntas_disparadoras": [
            "¿Los andamios tienen barandas completas, base firme y arnés anclado cuando superan 1.80 m?",
            "¿Las extensiones eléctricas de obra tienen enchufes industriales y están levantadas del suelo húmedo?",
            "¿Todo el personal usa casco, botas con puntera y lentes al picar o cortar con amoladora?",
        ],
        "patrones_actividad_mtpe": [
            "CONSTRUCCION",
        ],
    },
    "otro": {
        "codigo": "otro",
        "etiqueta": "Otro negocio o taller operativo",
        "descripcion_corta": "Lavandería, panadería, imprenta, confección, ferretería u otro local operativo.",
        "preguntas_disparadoras": [
            "¿El tablero eléctrico tiene tapa cerrada, llave diferencial y cables sin empates con cinta?",
            "¿Las salidas de evacuación, botiquín y extintor están visibles y sin candados ni bultos delante?",
            "¿Las máquinas con partes que giran o cortan tienen resguardos y botón de parada accesible?",
        ],
        "patrones_actividad_mtpe": [],
    },
}

TIPOS_EMPRESA: list[dict[str, str]] = [
    {"codigo": "micro_remype", "etiqueta": "Microempresa (inscrita en REMYPE)"},
    {"codigo": "pequena_remype", "etiqueta": "Pequeña empresa (inscrita en REMYPE)"},
    {"codigo": "no_mype", "etiqueta": "No inscrita en REMYPE / Régimen general"},
]

TRAMOS_TRABAJADORES: list[dict[str, object]] = [
    {"codigo": "1-10", "etiqueta": "1 a 10 trabajadores", "supera_umbral_20": False},
    {"codigo": "11-19", "etiqueta": "11 a 19 trabajadores", "supera_umbral_20": False},
    {"codigo": "20-50", "etiqueta": "20 a 50 trabajadores", "supera_umbral_20": True},
    {"codigo": "51+", "etiqueta": "Más de 50 trabajadores", "supera_umbral_20": True},
]


def is_gemini_configured() -> bool:
    """Indica si existe al menos una clave de API real configurada en el entorno."""
    return len(get_gemini_api_keys()) > 0
