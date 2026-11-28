"""Servicio RAG normativo sobre base_normativa_sst.json y rag_index_sst.npz."""

from __future__ import annotations

import json
import logging
import re
import unicodedata

import numpy as np
from google import genai

from backend.config import (
    BASE_NORMATIVA_PATH,
    GEMINI_API_KEY,
    GEMINI_EMBEDDING_MODEL,
    RAG_INDEX_PATH,
    is_gemini_configured,
)
from backend.schemas import CitaLegal

logger = logging.getLogger(__name__)

_STOPWORDS_ES = {
    "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "al",
    "y", "o", "en", "con", "sin", "por", "para", "sobre", "entre", "que", "se",
    "su", "sus", "no", "si", "es", "son", "esta", "estan", "hay", "como", "mas",
}

_docs: list[dict] | None = None
_docs_by_id: dict[str, dict] = {}
_index_ids: list[str] = []
_index_matrix: np.ndarray | None = None
_modo_activo: str = "no_inicializado"


def _normalizar_tokens(texto: str) -> set[str]:
    norm = unicodedata.normalize("NFKD", texto or "")
    norm = "".join(ch for ch in norm if not unicodedata.combining(ch)).lower()
    tokens = re.findall(r"[a-z0-9]{3,}", norm)
    return {t for t in tokens if t not in _STOPWORDS_ES}


def _cargar_documentos() -> list[dict]:
    global _docs, _docs_by_id
    if _docs is None:
        with BASE_NORMATIVA_PATH.open("r", encoding="utf-8") as fh:
            _docs = json.load(fh)
        _docs_by_id = {doc["id"]: doc for doc in _docs}
    assert _docs is not None
    return _docs


def _normalizar_matriz(matriz: np.ndarray) -> np.ndarray:
    normas = np.linalg.norm(matriz, axis=1, keepdims=True)
    normas = np.where(normas == 0, 1.0, normas)
    return (matriz / normas).astype(np.float32)


def _generar_y_guardar_indice(docs: list[dict]) -> tuple[list[str], np.ndarray]:
    client = genai.Client(api_key=GEMINI_API_KEY)
    textos = [
        f"{d['norma']} {d['articulo']} — {d['tema']}. Categorías: {', '.join(d.get('categoria_sst', []))}. {d['texto']}"
        for d in docs
    ]
    response = client.models.embed_content(
        model=GEMINI_EMBEDDING_MODEL,
        contents=textos,
    )
    vectores = np.array([emb.values for emb in response.embeddings], dtype=np.float32)
    ids = np.array([d["id"] for d in docs])
    RAG_INDEX_PATH.parent.mkdir(parents=True, exist_ok=True)
    np.savez(RAG_INDEX_PATH, ids=ids, embeddings=vectores)
    return [str(i) for i in ids], _normalizar_matriz(vectores)


def inicializar_rag() -> None:
    """Carga la base normativa y el índice .npz (generándolo si falta y hay API key)."""
    global _index_ids, _index_matrix, _modo_activo
    docs = _cargar_documentos()

    if RAG_INDEX_PATH.exists():
        data = np.load(RAG_INDEX_PATH, allow_pickle=False)
        ids = [str(x) for x in data["ids"].tolist()]
        matriz = np.asarray(data["embeddings"], dtype=np.float32)
        pares = [(doc_id, matriz[i]) for i, doc_id in enumerate(ids) if doc_id in _docs_by_id]
        if pares:
            _index_ids = [p[0] for p in pares]
            _index_matrix = _normalizar_matriz(np.vstack([p[1] for p in pares]))
            _modo_activo = (
                "embeddings_npz_gemini" if is_gemini_configured() else "npz_cargado_fallback_determinista"
            )
            return

    if is_gemini_configured():
        try:
            _index_ids, _index_matrix = _generar_y_guardar_indice(docs)
            _modo_activo = "embeddings_npz_gemini"
            return
        except Exception as exc:  # pragma: no cover - depende de red/API
            logger.warning("No se pudo generar rag_index_sst.npz con Gemini: %s", exc)

    _index_ids = []
    _index_matrix = None
    _modo_activo = "fallback_determinista"


def _doc_a_cita(doc: dict, score: float) -> CitaLegal:
    return CitaLegal(
        id=doc["id"],
        norma=doc["norma"],
        articulo=doc["articulo"],
        tema=doc["tema"],
        texto=doc["texto"],
        relevancia=round(float(score), 4),
    )


def _buscar_fallback(query: str, top_k: int, categoria_sst: str | None) -> list[CitaLegal]:
    docs = _cargar_documentos()
    q_tokens = _normalizar_tokens(query)
    cat_tokens = _normalizar_tokens(categoria_sst or "")

    puntuados: list[tuple[float, dict]] = []
    for doc in docs:
        doc_cats = {t for c in doc.get("categoria_sst", []) for t in _normalizar_tokens(c)}
        doc_tokens = _normalizar_tokens(
            f"{doc['norma']} {doc['articulo']} {doc['tema']} {doc['texto']} {' '.join(doc.get('categoria_sst', []))}"
        )
        overlap = len(q_tokens & doc_tokens)
        cat_bonus = 3.0 if (cat_tokens and (cat_tokens & doc_cats or cat_tokens & doc_tokens)) else 0.0
        score = float(overlap) + cat_bonus
        puntuados.append((score, doc))

    puntuados.sort(key=lambda item: item[0], reverse=True)
    return [_doc_a_cita(doc, score) for score, doc in puntuados[:top_k]]


def _rankear_por_vector(
    q_vec: np.ndarray,
    categoria_sst: str | None,
    top_k: int,
) -> list[CitaLegal]:
    assert _index_matrix is not None
    q_norm = np.linalg.norm(q_vec)
    if q_norm <= 0:
        return []
    q_unit = q_vec / q_norm
    sims = _index_matrix @ q_unit
    cat_tokens = _normalizar_tokens(categoria_sst or "")
    scores: list[tuple[float, dict]] = []
    for idx, doc_id in enumerate(_index_ids):
        doc = _docs_by_id[doc_id]
        bonus = 0.05 if (cat_tokens & _normalizar_tokens(" ".join(doc.get("categoria_sst", [])))) else 0.0
        scores.append((float(sims[idx]) + bonus, doc))
    scores.sort(key=lambda item: item[0], reverse=True)
    return [_doc_a_cita(doc, score) for score, doc in scores[:top_k]]


def buscar_normativa_lote(
    queries: list[tuple[str, str | None]],
    top_k: int = 2,
    modo_rapido: bool = False,
) -> list[list[CitaLegal]]:
    """Enriquece múltiples hallazgos en lote (o < 1 ms en RAM cuando modo_rapido=True)."""
    if not queries:
        return []
    if _docs is None:
        inicializar_rag()

    consultas_completas = [f"{cat or ''} {q}".strip() for q, cat in queries]

    if modo_rapido:
        return [
            _buscar_fallback(consultas_completas[idx], top_k=top_k, categoria_sst=queries[idx][1])
            for idx in range(len(queries))
        ]

    if _index_matrix is not None and _index_ids and is_gemini_configured():
        try:
            client = genai.Client(api_key=GEMINI_API_KEY)
            res = client.models.embed_content(
                model=GEMINI_EMBEDDING_MODEL,
                contents=consultas_completas,
            )
            resultados: list[list[CitaLegal]] = []
            for idx, emb in enumerate(res.embeddings):
                q_vec = np.asarray(emb.values, dtype=np.float32)
                citas = _rankear_por_vector(q_vec, queries[idx][1], top_k)
                if citas:
                    resultados.append(citas)
                else:
                    resultados.append(
                        _buscar_fallback(consultas_completas[idx], top_k=top_k, categoria_sst=queries[idx][1])
                    )
            if len(resultados) == len(queries):
                return resultados
        except Exception as exc:  # pragma: no cover - fallback automático
            logger.warning("Fallo búsqueda por embeddings en lote, usando fallback determinista: %s", exc)

    return [
        _buscar_fallback(consultas_completas[idx], top_k=top_k, categoria_sst=queries[idx][1])
        for idx in range(len(queries))
    ]


def buscar_normativa(
    query: str,
    top_k: int = 2,
    categoria_sst: str | None = None,
) -> list[CitaLegal]:
    """Devuelve hasta top_k artículos verificados del JSON local."""
    return buscar_normativa_lote([(query, categoria_sst)], top_k=top_k)[0]


def estado_servicio() -> dict[str, object]:
    """Devuelve estado del índice RAG para /api/health."""
    if _docs is None:
        inicializar_rag()
    return {
        "ok": True,
        "articulos_normativos": len(_docs or []),
        "index_npz_existe": RAG_INDEX_PATH.exists(),
        "vectores_cargados": int(_index_matrix.shape[0]) if _index_matrix is not None else 0,
        "dimension_embedding": int(_index_matrix.shape[1]) if _index_matrix is not None else 0,
        "modo_activo": _modo_activo,
    }
