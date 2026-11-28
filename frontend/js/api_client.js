/**
 * Cliente HTTP y compresión de imágenes en el navegador para PrevénMYPE.
 * Usa rutas relativas para funcionar tanto en localhost como en IP local LAN.
 */

export async function obtenerCatalogos() {
  let resp;
  try {
    resp = await fetch("/api/catalogos", {
      method: "GET",
      headers: { Accept: "application/json" },
    });
  } catch {
    const err = new Error(
      "No se pudo conectar con el servidor. Revisa tu conexión e intenta nuevamente."
    );
    err.retryable = true;
    throw err;
  }
  if (!resp.ok) {
    const err = new Error("No se pudieron cargar los rubros y regiones del servidor.");
    err.retryable = resp.status >= 500;
    throw err;
  }
  return resp.json();
}

function leerImagenDesdeArchivo(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("No se pudo leer la imagen seleccionada. Prueba con JPG o PNG."));
    };
    img.src = url;
  });
}

function canvasABlob(canvas, calidad) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error("No se pudo comprimir la foto en el navegador."));
          return;
        }
        resolve(blob);
      },
      "image/jpeg",
      calidad
    );
  });
}

/**
 * Redimensiona la foto a máximo 1280px por lado y exporta a JPEG calidad 0.82
 * (con ajuste a 0.72 si aún supera 300 KB) antes de enviarla al backend.
 */
export async function comprimirImagen(file, maxLado = 1280, calidadInicial = 0.82) {
  const img = await leerImagenDesdeArchivo(file);
  const escala = Math.min(1, maxLado / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * escala));
  const height = Math.max(1, Math.round(img.height * escala));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Tu navegador no soporta compresión en canvas.");
  }
  ctx.drawImage(img, 0, 0, width, height);

  let blob = await canvasABlob(canvas, calidadInicial);
  if (blob.size > 300 * 1024) {
    blob = await canvasABlob(canvas, 0.72);
  }

  const baseName = (file.name || "local").replace(/\.[^.]+$/, "");
  return {
    blob,
    filename: `${baseName}.jpg`,
    width,
    height,
    sizeBytes: blob.size,
    previewUrl: URL.createObjectURL(blob),
  };
}

function traducirErrorHttp(status, detail) {
  if (status === 400) {
    return detail || "La imagen o los datos del negocio no son válidos.";
  }
  if (status === 401) {
    return "La clave de Gemini API configurada en el servidor no es válida.";
  }
  if (status === 413) {
    return "La imagen supera el tamaño permitido. Intenta con otra toma.";
  }
  if (status === 429) {
    return "El sistema de análisis tiene alta demanda en este momento. Espera unos segundos y vuelve a intentar.";
  }
  if (status === 503) {
    if (detail && detail.includes("GEMINI_API_KEY")) {
      return "Falta configurar la clave de Gemini en el servidor para analizar imágenes.";
    }
    return "El sistema de análisis tiene alta demanda en este momento. Espera unos segundos y vuelve a intentar.";
  }
  if (status === 504) {
    return "El análisis tardó demasiado. Intenta con mejor señal o una foto más ligera.";
  }
  return "Ocurrió un problema temporal al analizar la foto. Intenta nuevamente en unos segundos.";
}

export async function analizarVisual({
  imagenBlob,
  filename,
  rubro_ui,
  region,
  tipo_empresa,
  tramo_trabajadores,
  rol_usuario = "dueno_mype",
  origen = "foto",
  camara_id = "CAM 01",
  signal = undefined,
}) {
  const formData = new FormData();
  formData.append("imagen", imagenBlob, filename || "local.jpg");
  formData.append("rubro_ui", rubro_ui);
  formData.append("region", region);
  formData.append("tipo_empresa", tipo_empresa);
  formData.append("tramo_trabajadores", tramo_trabajadores);
  formData.append("rol_usuario", rol_usuario);
  formData.append("origen", origen);
  if (origen === "vigia") {
    formData.append("camara_id", (camara_id || "CAM 01").trim() || "CAM 01");
  }

  let resp;
  try {
    resp = await fetch("/api/analizar-visual", {
      method: "POST",
      body: formData,
      signal,
    });
  } catch (err) {
    const isAbort = err?.name === "AbortError";
    const friendly = new Error(
      isAbort
        ? "El análisis tardó demasiado (más de 45 s). Intenta nuevamente."
        : "No se pudo conectar con el servidor. Revisa tu conexión e intenta nuevamente."
    );
    friendly.retryable = true;
    throw friendly;
  }

  if (!resp.ok) {
    let detail = "";
    try {
      const errJson = await resp.json();
      detail = typeof errJson?.detail === "string" ? errJson.detail : "";
    } catch {
      detail = "";
    }
    const err = new Error(traducirErrorHttp(resp.status, detail));
    err.status = resp.status;
    err.retryable = resp.status === 503 || resp.status === 429 || resp.status === 504;
    throw err;
  }

  return resp.json();
}

export async function obtenerAlertas() {
  const resp = await fetch("/api/alertas", {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!resp.ok) {
    throw new Error("No se pudieron consultar las alertas en memoria.");
  }
  return resp.json();
}

export async function actualizarEstadoAlerta(idAlerta, estado) {
  const resp = await fetch(`/api/alertas/${encodeURIComponent(idAlerta)}/estado`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ estado }),
  });
  if (!resp.ok) {
    throw new Error("No se pudo actualizar el estado de la alerta.");
  }
  return resp.json();
}

export async function limpiarAlertas() {
  const resp = await fetch("/api/alertas", {
    method: "DELETE",
    headers: { Accept: "application/json" },
  });
  if (!resp.ok) {
    throw new Error("No se pudieron limpiar las alertas de esta sesión.");
  }
  return resp.json();
}

export async function analizarEvidencia({
  evidenciaBlob,
  evidenciaFilename,
  audioBlob = null,
  audioFilename = null,
  rubro_ui,
  region,
  tipo_empresa,
  tramo_trabajadores,
  rol_usuario = "dueno_mype",
}) {
  const formData = new FormData();
  formData.append("evidencia", evidenciaBlob, evidenciaFilename || "evidencia.jpg");
  if (audioBlob) {
    formData.append("audio", audioBlob, audioFilename || "explicacion.webm");
  }
  formData.append("rubro_ui", rubro_ui);
  formData.append("region", region);
  formData.append("tipo_empresa", tipo_empresa);
  formData.append("tramo_trabajadores", tramo_trabajadores);
  formData.append("rol_usuario", rol_usuario);

  let resp;
  try {
    resp = await fetch("/api/analizar-evidencia", {
      method: "POST",
      body: formData,
    });
  } catch {
    const err = new Error(
      "No se pudo conectar con el servidor. Revisa tu conexión e intenta nuevamente."
    );
    err.retryable = true;
    throw err;
  }

  if (!resp.ok) {
    let detail = "";
    try {
      const errJson = await resp.json();
      detail = typeof errJson?.detail === "string" ? errJson.detail : "";
    } catch {
      detail = "";
    }
    const err = new Error(traducirErrorHttp(resp.status, detail));
    err.status = resp.status;
    err.retryable = resp.status === 503 || resp.status === 429 || resp.status === 504;
    throw err;
  }

  return resp.json();
}

export async function analizarVoz({
  audioBlob,
  audioFilename,
  imagenBlob = null,
  imagenFilename = null,
  rubro_ui,
  region,
  tipo_empresa,
  tramo_trabajadores,
  rol_usuario = "dueno_mype",
}) {
  const formData = new FormData();
  formData.append("audio", audioBlob, audioFilename || "nota-voz.webm");
  if (imagenBlob) {
    formData.append("imagen", imagenBlob, imagenFilename || "apoyo.jpg");
  }
  formData.append("rubro_ui", rubro_ui);
  formData.append("region", region);
  formData.append("tipo_empresa", tipo_empresa);
  formData.append("tramo_trabajadores", tramo_trabajadores);
  formData.append("rol_usuario", rol_usuario);

  let resp;
  try {
    resp = await fetch("/api/analizar-voz", {
      method: "POST",
      body: formData,
    });
  } catch {
    const err = new Error(
      "No se pudo conectar con el servidor. Revisa tu conexión e intenta nuevamente."
    );
    err.retryable = true;
    throw err;
  }

  if (!resp.ok) {
    let detail = "";
    try {
      const errJson = await resp.json();
      detail = typeof errJson?.detail === "string" ? errJson.detail : "";
    } catch {
      detail = "";
    }
    const err = new Error(traducirErrorHttp(resp.status, detail));
    err.status = resp.status;
    err.retryable = resp.status === 503 || resp.status === 429 || resp.status === 504;
    throw err;
  }

  return resp.json();
}

export async function obtenerPreguntasEntrevista(
  rubro_ui,
  region,
  hallazgosCamara = [],
  dinamico = true
) {
  const params = new URLSearchParams({
    rubro_ui,
    region,
    dinamico: dinamico ? "true" : "false",
  });
  const hallazgosLimpios = (hallazgosCamara || []).map((h) => String(h || "").trim()).filter(Boolean);
  if (hallazgosLimpios.length > 0) {
    params.set("hallazgos_camara", hallazgosLimpios.slice(0, 5).join("|"));
  }
  const resp = await fetch(`/api/entrevista-mtpe/preguntas?${params.toString()}`, {
    method: "GET",
    headers: { Accept: "application/json" },
  });
  if (!resp.ok) {
    throw new Error("No se pudieron cargar las preguntas rápidas del MTPE.");
  }
  return resp.json();
}

export async function evaluarEntrevista({ perfil, respuestas }) {
  let resp;
  try {
    resp = await fetch("/api/entrevista-mtpe/evaluar", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ perfil, respuestas }),
    });
  } catch {
    const err = new Error(
      "No se pudo conectar con el servidor. Revisa tu conexión e intenta nuevamente."
    );
    err.retryable = true;
    throw err;
  }

  if (!resp.ok) {
    let detail = "";
    try {
      const errJson = await resp.json();
      detail = typeof errJson?.detail === "string" ? errJson.detail : "";
    } catch {
      detail = "";
    }
    const err = new Error(traducirErrorHttp(resp.status, detail));
    err.status = resp.status;
    err.retryable = resp.status === 503 || resp.status === 429 || resp.status === 504;
    throw err;
  }

  return resp.json();
}

export async function consultarAgente({
  perfil,
  pregunta,
  historial = [],
  contexto_hallazgos = [],
}) {
  let resp;
  try {
    resp = await fetch("/api/agente/consultar", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        perfil,
        pregunta,
        historial,
        contexto_hallazgos,
      }),
    });
  } catch {
    const err = new Error(
      "No se pudo conectar con tu Agente Prevencionista. Revisa tu conexión e intenta nuevamente."
    );
    err.retryable = true;
    throw err;
  }

  if (!resp.ok) {
    let detail = "";
    try {
      const errJson = await resp.json();
      detail = typeof errJson?.detail === "string" ? errJson.detail : "";
    } catch {
      detail = "";
    }
    const err = new Error(traducirErrorHttp(resp.status, detail));
    err.status = resp.status;
    err.retryable = resp.status === 503 || resp.status === 429 || resp.status === 504;
    throw err;
  }

  return resp.json();
}
