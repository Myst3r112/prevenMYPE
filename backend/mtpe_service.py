"""Servicio de consulta histórica sobre los datasets oficiales del MTPE (2012–2024)."""

from __future__ import annotations

import unicodedata
from pathlib import Path

import pandas as pd

from backend.config import ACCIDENTES_CSV_PATH, ENFERMEDADES_CSV_PATH, RUBROS_UI
from backend.schemas import CausaFrecuencia, ResumenMTPE

_GENERICOS_EXCLUIR = {
    "OTRAS FORMAS",
    "OTRAS FORMAS DE ACCIDENTE NO CLASIFICADAS POR FALTA DE DATOS SUFICIENTES",
    "OTROS",
    "AGENTES NO CLASIFICADOS POR FALTA DE DATOS SUFICIENTES",
    "NO DETERMINADO",
    "OTROS APARATOS",
}

_df_accidentes: pd.DataFrame | None = None
_df_enfermedades: pd.DataFrame | None = None


def _normalizar(texto: object) -> str:
    """Convierte a mayúsculas sin tildes ni espacios extremos."""
    s = str(texto or "").strip()
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    return " ".join(s.upper().split())


def _detectar_fila_encabezado(path: Path) -> int:
    """Localiza el índice de la fila con los nombres reales de columnas (FECHA_CORTE...)."""
    with path.open("r", encoding="utf-8-sig") as fh:
        for idx in range(10):
            line = fh.readline()
            if not line:
                break
            if line.lstrip("\ufeff").startswith("FECHA_CORTE"):
                return idx
    raise ValueError(f"No se encontró la fila de encabezados FECHA_CORTE en {path}")


def _cargar_csv_mtpe(path: Path) -> pd.DataFrame:
    """Carga un CSV limpio del MTPE saltando las filas de título/banner iniciales."""
    skip = _detectar_fila_encabezado(path)
    df = pd.read_csv(path, skiprows=skip, encoding="utf-8-sig", dtype=str).fillna("")
    df.columns = [col.strip() for col in df.columns]
    for col in df.columns:
        df[col] = df[col].astype(str).str.strip()
    df["_ACT_NORM"] = df["ACTIVIDAD_ECONÓMICA"].map(_normalizar)
    df["_REG_NORM"] = df["REGIÓN"].map(_normalizar)
    return df


def inicializar_mtpe() -> None:
    """Carga ambos CSV del MTPE en memoria si aún no están cargados."""
    global _df_accidentes, _df_enfermedades
    if _df_accidentes is None:
        _df_accidentes = _cargar_csv_mtpe(ACCIDENTES_CSV_PATH)
    if _df_enfermedades is None:
        _df_enfermedades = _cargar_csv_mtpe(ENFERMEDADES_CSV_PATH)


def _get_dataframes() -> tuple[pd.DataFrame, pd.DataFrame]:
    inicializar_mtpe()
    assert _df_accidentes is not None and _df_enfermedades is not None
    return _df_accidentes, _df_enfermedades


def _filtrar_por_rubro(df: pd.DataFrame, rubro_ui: str) -> pd.DataFrame:
    rubro = RUBROS_UI.get(rubro_ui) or RUBROS_UI["otro"]
    patrones = [_normalizar(p) for p in rubro["patrones_actividad_mtpe"] if p.strip()]
    if not patrones:
        return df
    mask = df["_ACT_NORM"].apply(lambda val: any(p in val for p in patrones))
    return df[mask]


def _filtrar_por_region(df: pd.DataFrame, region: str) -> pd.DataFrame:
    reg_norm = _normalizar(region)
    if not reg_norm or reg_norm in {"TODAS", "NACIONAL", "PERU"}:
        return df
    exacto = df[df["_REG_NORM"] == reg_norm]
    if not exacto.empty:
        return exacto
    if reg_norm == "LIMA":
        return df[df["_REG_NORM"].str.startswith("LIMA")]
    return df[df["_REG_NORM"].str.contains(reg_norm, regex=False)]


def _top_columna(df: pd.DataFrame, columna: str, top_n: int = 3) -> list[CausaFrecuencia]:
    if df.empty or columna not in df.columns:
        return []
    serie = df[columna][df[columna].str.len() > 0]
    conteo = serie.value_counts()
    especificos = [
        CausaFrecuencia(nombre=str(nombre), casos=int(casos))
        for nombre, casos in conteo.items()
        if _normalizar(nombre) not in _GENERICOS_EXCLUIR
    ]
    if len(especificos) >= top_n:
        return especificos[:top_n]
    genericos = [
        CausaFrecuencia(nombre=str(nombre), casos=int(casos))
        for nombre, casos in conteo.items()
        if _normalizar(nombre) in _GENERICOS_EXCLUIR
    ]
    return (especificos + genericos)[:top_n]


def obtener_regiones_disponibles() -> list[str]:
    """Devuelve la lista ordenada de regiones reales presentes en los CSV del MTPE."""
    df_acc, df_enf = _get_dataframes()
    regiones = set(df_acc["REGIÓN"].tolist()) | set(df_enf["REGIÓN"].tolist())
    regiones_limpias = sorted({r.strip() for r in regiones if r and r.strip()})
    return regiones_limpias


def consultar_siniestralidad_mtpe(rubro_ui: str, region: str) -> ResumenMTPE:
    """Consulta totales históricos y Top 3 de causas, agentes y enfermedades del MTPE."""
    df_acc, df_enf = _get_dataframes()
    rubro_cfg = RUBROS_UI.get(rubro_ui) or RUBROS_UI["otro"]

    acc_rubro = _filtrar_por_rubro(df_acc, rubro_ui)
    enf_rubro = _filtrar_por_rubro(df_enf, rubro_ui)

    acc_reg = _filtrar_por_region(acc_rubro, region)
    enf_reg = _filtrar_por_region(enf_rubro, region)

    reg_norm = _normalizar(region)
    es_nacional = not reg_norm or reg_norm in {"TODAS", "NACIONAL", "PERU"}

    if es_nacional:
        acc_objetivo = acc_rubro
        enf_objetivo = enf_rubro
        alcance = f"Nacional ({rubro_cfg['etiqueta']})"
    elif not acc_reg.empty or not enf_reg.empty:
        acc_objetivo = acc_reg if not acc_reg.empty else acc_rubro
        enf_objetivo = enf_reg if not enf_reg.empty else enf_rubro
        alcance = (
            f"Región {region.strip().upper()} ({rubro_cfg['etiqueta']})"
            if not acc_reg.empty and not enf_reg.empty
            else f"Región {region.strip().upper()} con respaldo nacional del rubro"
        )
    else:
        acc_objetivo = acc_rubro
        enf_objetivo = enf_rubro
        alcance = f"Nacional del rubro (sin registros propios en {region.strip().upper()})"

    return ResumenMTPE(
        rubro_ui=rubro_cfg["codigo"],
        rubro_etiqueta=rubro_cfg["etiqueta"],
        region_solicitada=region.strip().upper() or "NACIONAL",
        alcance_filtro=alcance,
        total_accidentes_mortales=int(len(acc_objetivo)),
        total_enfermedades_ocupacionales=int(len(enf_objetivo)),
        top_causas_accidentes=_top_columna(acc_objetivo, "V_DESFORMA", top_n=3),
        top_agentes_causantes=_top_columna(acc_objetivo, "V_DESAGENTE", top_n=3),
        top_enfermedades=_top_columna(enf_objetivo, "TIPO_DE_ENFERMEDAD", top_n=3),
        regiones_disponibles=obtener_regiones_disponibles(),
    )


def estado_servicio() -> dict[str, object]:
    """Devuelve métricas diagnósticas de los CSV cargados para /api/health."""
    df_acc, df_enf = _get_dataframes()
    cols_acc = [c for c in df_acc.columns if not c.startswith("_")]
    cols_enf = [c for c in df_enf.columns if not c.startswith("_")]
    return {
        "ok": True,
        "accidentes_mortales_filas": int(len(df_acc)),
        "accidentes_mortales_columnas": cols_acc,
        "enfermedades_ocupacionales_filas": int(len(df_enf)),
        "enfermedades_ocupacionales_columnas": cols_enf,
        "regiones_total": len(obtener_regiones_disponibles()),
    }
