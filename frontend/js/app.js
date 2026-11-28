/**
 * Orquestador principal de la interfaz móvil HCI de PrevénMYPE (MVP v1.0 — Cortes 1–3B).
 */

import { analizarEvidencia, comprimirImagen, obtenerCatalogos } from "/static/js/api_client.js";
import { CanvasOverlay } from "/static/js/canvas_overlay.js";
import {
  descargarPreIpercCSV,
  renderHallazgos,
  renderObligaciones,
  renderPreIPERC,
  renderResumenImpacto,
} from "/static/js/reporte_ui.js";
import { AgenteChatController } from "/static/js/agente_chat.js";
import { InclusivoController } from "/static/js/inclusivo_ui.js";
import { VigiaController } from "/static/js/vigia_camera.js";

const ICONOS_RUBRO = {
  taller_mecanico: "\u{1F527}",
  carpinteria: "\u{1FA9A}",
  cocina_restaurante: "\u{1F373}",
  bodega_almacen: "\u{1F4E6}",
  construccion: "\u{1F3D7}\uFE0F",
  otro: "\u{1F3EA}",
};

const state = {
  currentStep: 1,
  activeModeTab: "vigia",
  rol_usuario: "dueno_mype",
  rubro_ui: "taller_mecanico",
  region: "LIMA",
  tipo_empresa: "micro_remype",
  tramo_trabajadores: "1-10",
  fotoComprimida: null,
  evidenciaVideo: null,
  evidenciaAudio: null,
  evAudioRecorder: null,
  evAudioStream: null,
  evAudioChunks: [],
  evAudioTimer: null,
  evAudioSeconds: 0,
  reporteEsVideo: false,
  vigiaSnapshotUrl: null,
  inclusivoSnapshotUrl: null,
  catalogosRubros: [],
  reporte: null,
  dismissedIds: new Set(),
  selectedId: null,
  boxesVisible: true,
  isLoading: false,
};

let overlay = null;
let vigia = null;
let inclusivo = null;
let agenteChat = null;
let loadingTimer = null;
let lastRetryAction = null;

const els = {
  stepperItems: document.querySelectorAll(".step-item"),
  stepPanels: document.querySelectorAll(".step-panel"),
  rolUsuarioGroup: document.getElementById("rol-usuario-group"),
  step2RolBadge: document.getElementById("step2-rol-badge"),
  step3RolBadge: document.getElementById("step3-rol-badge"),
  rubrosGrid: document.getElementById("rubros-grid"),
  regionSelect: document.getElementById("region-select"),
  tipoEmpresaGroup: document.getElementById("tipo-empresa-group"),
  tramosGroup: document.getElementById("tramos-group"),
  modeTabs: document.querySelectorAll("[data-mode-tab]"),
  panelVigia: document.getElementById("panel-vigia"),
  panelFoto: document.getElementById("panel-foto"),
  panelInclusivo: document.getElementById("panel-inclusivo"),
  fotoInput: document.getElementById("foto-input"),
  fotoMeta: document.getElementById("foto-meta"),
  previewWrapper: document.getElementById("preview-wrapper"),
  fotoPreview: document.getElementById("foto-preview"),
  evidenciaVideoPreview: document.getElementById("evidencia-video-preview"),
  btnEvAudioRecord: document.getElementById("btn-ev-audio-record"),
  btnEvAudioStop: document.getElementById("btn-ev-audio-stop"),
  evAudioTimer: document.getElementById("ev-audio-timer"),
  evAudioInput: document.getElementById("ev-audio-input"),
  evAudioMeta: document.getElementById("ev-audio-meta"),
  evAudioPlayer: document.getElementById("ev-audio-player"),
  btnEvAudioClear: document.getElementById("btn-ev-audio-clear"),
  loadingPanel: document.getElementById("loading-panel"),
  progressSteps: document.querySelectorAll("#progress-steps li"),
  errorBanner: document.getElementById("error-banner"),
  errorBannerText: document.getElementById("error-banner-text"),
  errorRetryBtn: document.getElementById("error-retry-btn"),
  errorCloseBtn: document.getElementById("error-close-btn"),
  vigiaBgBar: document.getElementById("vigia-bg-bar"),
  vigiaBgText: document.getElementById("vigia-bg-text"),
  vigiaBgAlertPill: document.getElementById("vigia-bg-alert-pill"),
  btnBgVerCamaras: document.getElementById("btn-bg-ver-camaras"),
  btnBgDetenerTodas: document.getElementById("btn-bg-detener-todas"),
  stickyBack: document.getElementById("btn-sticky-back"),
  stickyPrimary: document.getElementById("btn-sticky-primary"),
  reporteSubtitulo: document.getElementById("reporte-subtitulo"),
  insuficientePanel: document.getElementById("insuficiente-panel"),
  insuficienteMensaje: document.getElementById("insuficiente-mensaje"),
  visorCard: document.getElementById("visor-card"),
  resumenEspacioText: document.getElementById("resumen-espacio-text"),
  btnToggleBoxes: document.getElementById("btn-toggle-boxes"),
  overlayCanvas: document.getElementById("overlay-canvas"),
  reporteVideoPlayer: document.getElementById("reporte-video-player"),
  visorHelpText: document.getElementById("visor-help-text"),
  resumenImpacto: document.getElementById("resumen-impacto"),
  hallazgosSection: document.getElementById("hallazgos-section"),
  hallazgosCountBadge: document.getElementById("hallazgos-count-badge"),
  hallazgosLista: document.getElementById("hallazgos-lista"),
  avisoLimitesText: document.getElementById("aviso-limites-text"),
  obligacionesSection: document.getElementById("obligaciones-section"),
  ipercTbody: document.getElementById("iperc-tbody"),
  btnImprimir: document.getElementById("btn-imprimir"),
  btnDescargarCsv: document.getElementById("btn-descargar-csv"),
  btnOtraFotoTop: document.getElementById("btn-otra-foto-top"),
  btnReintentarFoto: document.getElementById("btn-reintentar-foto"),
  printMeta: document.getElementById("print-meta"),
  printDisclaimer: document.getElementById("print-disclaimer"),
};

function mostrarError(mensaje, retryAction = null) {
  els.errorBannerText.textContent = mensaje;
  lastRetryAction = typeof retryAction === "function" ? retryAction : null;
  els.errorRetryBtn.classList.toggle("is-hidden", lastRetryAction === null);
  els.errorBanner.classList.remove("is-hidden");
  els.errorBanner.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function limpiarError() {
  lastRetryAction = null;
  els.errorRetryBtn.classList.add("is-hidden");
  els.errorBanner.classList.add("is-hidden");
  els.errorBannerText.textContent = "";
}

function irAPaso(paso) {
  state.currentStep = paso;
  els.stepPanels.forEach((panel) => {
    panel.classList.toggle("is-active", panel.id === `step-${paso}`);
  });
  els.stepperItems.forEach((item) => {
    const n = Number(item.dataset.step);
    item.classList.toggle("is-active", n === paso);
    item.classList.toggle("is-done", n < paso || (n === 3 && state.reporte !== null && paso !== 3));
    const btn = item.querySelector(".step-btn");
    if (n === 3) {
      btn.disabled = state.reporte === null;
    }
  });
  actualizarStickyFooter();
  actualizarDockSegundoPlano();
  agenteChat?.setAvailable(paso === 2 || paso === 3);
  if (paso === 2) {
    agenteChat?.ensureBriefing();
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function actualizarDockSegundoPlano() {
  if (!vigia || !els.vigiaBgBar) {
    return;
  }
  const activeCount = vigia.getActiveCount();
  const viendoVigia = state.currentStep === 2 && state.activeModeTab === "vigia";
  const enSegundoPlano = activeCount > 0 && !viendoVigia;

  els.vigiaBgBar.classList.toggle("is-hidden", !enSegundoPlano);
  vigia.setBackgroundMode(enSegundoPlano);

  if (enSegundoPlano) {
    const hasAlert = vigia.hasActiveAlert();
    els.vigiaBgBar.classList.toggle("has-alert", hasAlert);
    els.vigiaBgAlertPill.classList.toggle("is-hidden", !hasAlert);
    els.vigiaBgText.textContent = `VIGÍA ACTIVO EN SEGUNDO PLANO · ${activeCount} ${
      activeCount === 1 ? "cámara vigilando" : "cámaras vigilando"
    }`;
  }
}

function actualizarStickyFooter() {
  if (state.currentStep === 1) {
    els.stickyBack.classList.add("is-hidden");
    els.stickyPrimary.textContent = "Continuar a revisar mi local";
    els.stickyPrimary.disabled = false;
  } else if (state.currentStep === 2) {
    els.stickyBack.classList.remove("is-hidden");
    els.stickyBack.disabled = state.isLoading;
    if (state.activeModeTab === "vigia") {
      const ch = vigia?.getFocusedChannel();
      els.stickyPrimary.textContent = "Analizar instante ahora";
      els.stickyPrimary.disabled = !ch?.isActive || ch?.inFlight;
    } else if (state.activeModeTab === "inclusivo") {
      els.stickyPrimary.textContent = inclusivo?.getPrimaryButtonLabel() || "Analizar ahora";
      els.stickyPrimary.disabled = !inclusivo?.canSubmitActive();
    } else {
      const tieneEvidencia = Boolean(state.fotoComprimida || state.evidenciaVideo);
      els.stickyPrimary.textContent = state.isLoading
        ? "Analizando evidencia..."
        : state.evidenciaVideo
        ? "Analizar video ahora"
        : "Analizar evidencia ahora";
      els.stickyPrimary.disabled = state.isLoading || !tieneEvidencia;
    }
  } else {
    els.stickyBack.classList.remove("is-hidden");
    els.stickyBack.disabled = false;
    els.stickyPrimary.textContent = "Volver a revisar mi local";
    els.stickyPrimary.disabled = false;
  }
}

function cambiarPestanaModo(tab) {
  state.activeModeTab = tab;
  els.modeTabs.forEach((btn) => {
    const active = btn.dataset.modeTab === tab;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  els.panelVigia.classList.toggle("is-hidden", tab !== "vigia");
  els.panelFoto.classList.toggle("is-hidden", tab !== "foto");
  els.panelInclusivo.classList.toggle("is-hidden", tab !== "inclusivo");
  if (tab === "inclusivo") {
    inclusivo?.syncPerfil();
  }
  actualizarStickyFooter();
  actualizarDockSegundoPlano();
}

function iniciarAnimacionCarga() {
  state.isLoading = true;
  els.loadingPanel.classList.remove("is-hidden");
  actualizarStickyFooter();

  let activo = 0;
  const pintar = () => {
    els.progressSteps.forEach((li, idx) => {
      li.classList.toggle("is-complete", idx < activo);
      li.classList.toggle("is-running", idx === activo);
    });
  };
  pintar();
  loadingTimer = window.setInterval(() => {
    if (activo < els.progressSteps.length - 1) {
      activo += 1;
      pintar();
    }
  }, 1600);
}

function detenerAnimacionCarga() {
  state.isLoading = false;
  if (loadingTimer !== null) {
    window.clearInterval(loadingTimer);
    loadingTimer = null;
  }
  els.loadingPanel.classList.add("is-hidden");
  actualizarStickyFooter();
}

function marcarRadioVisual(container, selector) {
  container.querySelectorAll(selector).forEach((card) => {
    const input = card.querySelector("input");
    card.classList.toggle("is-selected", Boolean(input?.checked));
  });
}

function renderCatalogos(catalogos) {
  const rubros = catalogos.rubros || [];
  state.catalogosRubros = rubros;
  if (rubros.length > 0) {
    state.rubro_ui = rubros[0].codigo;
    els.rubrosGrid.innerHTML = rubros
      .map(
        (r, idx) => `
        <label class="rubro-card ${idx === 0 ? "is-selected" : ""}">
          <input type="radio" name="rubro_ui" value="${r.codigo}" ${idx === 0 ? "checked" : ""}>
          <span class="rubro-icon" aria-hidden="true">${ICONOS_RUBRO[r.codigo] || "\u{1F3EA}"}</span>
          <span>
            <span class="rubro-title">${r.etiqueta}</span>
            <span class="rubro-desc">${r.descripcion_corta}</span>
          </span>
        </label>
      `
      )
      .join("");
  }

  const regiones = catalogos.regiones || ["LIMA"];
  els.regionSelect.innerHTML = regiones
    .map((reg) => `<option value="${reg}" ${reg === "LIMA" ? "selected" : ""}>${reg}</option>`)
    .join("");
  state.region = els.regionSelect.value || "LIMA";
}

function enfocarTarjetaHallazgo(idHallazgo) {
  state.selectedId = idHallazgo;
  refrescarHallazgosYTabla();
  const card = els.hallazgosLista.querySelector(`[data-hallazgo-id="${CSS.escape(idHallazgo)}"]`);
  if (card) {
    card.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

function refrescarHallazgosYTabla() {
  if (!state.reporte) {
    return;
  }
  renderHallazgos(
    els.hallazgosLista,
    els.hallazgosCountBadge,
    state.reporte.hallazgos,
    state.dismissedIds,
    state.selectedId,
    state.reporteEsVideo
  );
  renderPreIPERC(els.ipercTbody, state.reporte.pre_iperc, state.dismissedIds);
  if (!state.reporteEsVideo) {
    overlay?.setDismissed(state.dismissedIds);
  }
}

async function mostrarResultados(reporte, esVideo = false) {
  state.reporte = reporte;
  state.reporteEsVideo = Boolean(esVideo);
  state.dismissedIds = new Set();
  state.selectedId = null;
  state.boxesVisible = true;
  els.btnToggleBoxes.textContent = "Ocultar recuadros";

  els.reporteSubtitulo.textContent = `${reporte.resumen_mtpe.rubro_etiqueta} · ${reporte.perfil.region} · ${reporte.perfil.tramo_trabajadores} trabajadores`;
  els.printMeta.textContent = `Rubro: ${reporte.resumen_mtpe.rubro_etiqueta} | Región: ${reporte.perfil.region} | Trabajadores: ${reporte.perfil.tramo_trabajadores} | Fecha: ${new Date().toLocaleDateString("es-PE")}`;
  els.avisoLimitesText.textContent = reporte.aviso_limites;
  els.printDisclaimer.textContent = reporte.aviso_limites;

  const esInsuficiente = reporte.calidad_imagen === "INSUFICIENTE";
  const videoUrl = esVideo ? state.evidenciaVideo?.previewUrl : null;
  const imagenUrl =
    esVideo
      ? null
      : state.activeModeTab === "vigia"
      ? state.vigiaSnapshotUrl
      : state.activeModeTab === "inclusivo"
      ? state.inclusivoSnapshotUrl
      : state.fotoComprimida?.previewUrl;

  const mostrarVisor = !esInsuficiente && Boolean(videoUrl || imagenUrl);
  els.insuficientePanel.classList.toggle("is-hidden", !esInsuficiente);
  els.visorCard.classList.toggle("is-hidden", !mostrarVisor);
  els.hallazgosSection.classList.toggle("is-hidden", esInsuficiente);

  if (esInsuficiente) {
    els.insuficienteMensaje.textContent = reporte.mensaje_calidad;
  } else if (mostrarVisor && videoUrl) {
    els.resumenEspacioText.textContent = reporte.resumen_espacio;
    els.overlayCanvas.classList.add("is-hidden");
    els.btnToggleBoxes.classList.add("is-hidden");
    els.reporteVideoPlayer.src = videoUrl;
    els.reporteVideoPlayer.classList.remove("is-hidden");
    if (els.visorHelpText) {
      els.visorHelpText.textContent =
        "Usa el botón 'Ir al 00:XX' en cada riesgo para saltar directo al momento exacto del video.";
    }
  } else if (mostrarVisor && imagenUrl) {
    els.resumenEspacioText.textContent = reporte.resumen_espacio;
    els.reporteVideoPlayer.pause();
    els.reporteVideoPlayer.classList.add("is-hidden");
    els.overlayCanvas.classList.remove("is-hidden");
    els.btnToggleBoxes.classList.remove("is-hidden");
    if (els.visorHelpText) {
      els.visorHelpText.textContent =
        "Toca un recuadro sobre la foto para ir directo al riesgo, o toca un riesgo de la lista para ubicarlo aquí.";
    }
    await overlay.load(imagenUrl, reporte.hallazgos);
  }

  renderResumenImpacto(els.resumenImpacto, reporte);
  renderObligaciones(els.obligacionesSection, reporte.obligaciones_mype);
  refrescarHallazgosYTabla();
  irAPaso(3);
  if (mostrarVisor && imagenUrl) {
    overlay?.draw();
  }
}

function actualizarBadgeRol() {
  const esSup = state.rol_usuario === "supervisor_sst";
  els.step2RolBadge?.classList.toggle("is-hidden", !esSup);
  els.step3RolBadge?.classList.toggle("is-hidden", !esSup);
}

function setEvidenciaAudio(blob, filename) {
  if (state.evidenciaAudio?.url) {
    URL.revokeObjectURL(state.evidenciaAudio.url);
  }
  const url = URL.createObjectURL(blob);
  state.evidenciaAudio = { blob, filename, url };
  els.evAudioPlayer.src = url;
  els.evAudioPlayer.classList.remove("is-hidden");
  els.btnEvAudioClear.classList.remove("is-hidden");
  const kb = Math.max(1, Math.round(blob.size / 1024));
  els.evAudioMeta.textContent = `Audio descriptivo listo (${kb} KB) · se enviará junto a tu foto o video.`;
}

function limpiarEvidenciaAudio() {
  if (state.evidenciaAudio?.url) {
    URL.revokeObjectURL(state.evidenciaAudio.url);
  }
  state.evidenciaAudio = null;
  els.evAudioPlayer.pause();
  els.evAudioPlayer.removeAttribute("src");
  els.evAudioPlayer.classList.add("is-hidden");
  els.btnEvAudioClear.classList.add("is-hidden");
  els.evAudioInput.value = "";
  els.evAudioTimer.textContent = "00:00 / 00:35";
  els.evAudioMeta.textContent = "Opcional: puedes analizar tu foto o video sin audio.";
}

async function iniciarGrabacionAudioEvidencia() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    mostrarError("Tu navegador no permite grabar audio aquí. Puedes subir un archivo de audio.");
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.evAudioStream = stream;
    state.evAudioChunks = [];
    const mime = MediaRecorder.isTypeSupported("audio/webm")
      ? "audio/webm"
      : MediaRecorder.isTypeSupported("audio/ogg")
      ? "audio/ogg"
      : "";
    const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    state.evAudioRecorder = rec;

    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        state.evAudioChunks.push(e.data);
      }
    };
    rec.onstop = () => {
      const realMime = rec.mimeType || "audio/webm";
      const blob = new Blob(state.evAudioChunks, { type: realMime });
      setEvidenciaAudio(blob, realMime.includes("ogg") ? "explicacion.ogg" : "explicacion.webm");
      if (state.evAudioStream) {
        state.evAudioStream.getTracks().forEach((t) => t.stop());
        state.evAudioStream = null;
      }
    };

    rec.start();
    state.evAudioSeconds = 0;
    els.evAudioTimer.textContent = "00:00 / 00:35";
    els.btnEvAudioRecord.classList.add("is-hidden");
    els.btnEvAudioStop.classList.remove("is-hidden");

    state.evAudioTimer = window.setInterval(() => {
      state.evAudioSeconds += 1;
      const s = String(state.evAudioSeconds).padStart(2, "0");
      els.evAudioTimer.textContent = `00:${s} / 00:35`;
      if (state.evAudioSeconds >= 35) {
        detenerGrabacionAudioEvidencia();
      }
    }, 1000);
  } catch {
    mostrarError("No pudimos acceder al micrófono. Puedes subir un archivo de audio o continuar sin audio.");
  }
}

function detenerGrabacionAudioEvidencia() {
  if (state.evAudioTimer !== null) {
    window.clearInterval(state.evAudioTimer);
    state.evAudioTimer = null;
  }
  if (state.evAudioRecorder && state.evAudioRecorder.state !== "inactive") {
    state.evAudioRecorder.stop();
  } else if (state.evAudioStream) {
    state.evAudioStream.getTracks().forEach((t) => t.stop());
    state.evAudioStream = null;
  }
  els.btnEvAudioRecord.classList.remove("is-hidden");
  els.btnEvAudioStop.classList.add("is-hidden");
}

async function manejarSeleccionFoto(event) {
  limpiarError();
  const file = event.target.files?.[0];
  if (!file) {
    return;
  }

  const esVideo =
    file.type.startsWith("video/") || /\.(mp4|webm|mov)$/i.test(file.name || "");

  if (esVideo) {
    const maxVideoBytes = 20 * 1024 * 1024;
    if (file.size > maxVideoBytes) {
      mostrarError("El video supera el límite de 20 MB. Graba un recorrido más corto (15–30 s).");
      return;
    }
    if (state.fotoComprimida?.previewUrl) {
      URL.revokeObjectURL(state.fotoComprimida.previewUrl);
      state.fotoComprimida = null;
    }
    if (state.evidenciaVideo?.previewUrl) {
      URL.revokeObjectURL(state.evidenciaVideo.previewUrl);
    }
    const previewUrl = URL.createObjectURL(file);
    state.evidenciaVideo = {
      blob: file,
      filename: file.name || "recorrido.mp4",
      sizeBytes: file.size,
      previewUrl,
    };
    els.fotoPreview.classList.add("is-hidden");
    els.evidenciaVideoPreview.src = previewUrl;
    els.evidenciaVideoPreview.classList.remove("is-hidden");
    els.previewWrapper.classList.remove("is-hidden");

    const mb = (file.size / (1024 * 1024)).toFixed(1);
    els.fotoMeta.textContent = `Video listo (${mb} MB) · cargando duración...`;
    els.evidenciaVideoPreview.onloadedmetadata = () => {
      const dur = Math.round(els.evidenciaVideoPreview.duration || 0);
      els.fotoMeta.textContent = `Video listo (${mb} MB · ${dur} s) · se procesa solo en RAM.`;
    };
    actualizarStickyFooter();
    return;
  }

  try {
    if (state.evidenciaVideo?.previewUrl) {
      URL.revokeObjectURL(state.evidenciaVideo.previewUrl);
      state.evidenciaVideo = null;
    }
    if (state.fotoComprimida?.previewUrl) {
      URL.revokeObjectURL(state.fotoComprimida.previewUrl);
    }
    const comprimida = await comprimirImagen(file, 1280, 0.82);
    state.fotoComprimida = comprimida;
    els.evidenciaVideoPreview.pause();
    els.evidenciaVideoPreview.classList.add("is-hidden");
    els.fotoPreview.src = comprimida.previewUrl;
    els.fotoPreview.classList.remove("is-hidden");
    els.previewWrapper.classList.remove("is-hidden");
    const kb = Math.round(comprimida.sizeBytes / 1024);
    els.fotoMeta.textContent = `Foto lista: ${comprimida.width}x${comprimida.height} px (${kb} KB)`;
    actualizarStickyFooter();
  } catch (err) {
    mostrarError(err.message || "No se pudo procesar el archivo seleccionado.");
  }
}

async function ejecutarAnalisis() {
  limpiarError();
  const esVideo = Boolean(state.evidenciaVideo);
  const evidencia = esVideo ? state.evidenciaVideo : state.fotoComprimida;
  if (!evidencia) {
    mostrarError("Primero toma o selecciona una foto o video del local.");
    return;
  }
  iniciarAnimacionCarga();
  try {
    state.vigiaSnapshotUrl = null;
    const reporte = await analizarEvidencia({
      evidenciaBlob: evidencia.blob,
      evidenciaFilename: evidencia.filename,
      audioBlob: state.evidenciaAudio?.blob || null,
      audioFilename: state.evidenciaAudio?.filename || null,
      rubro_ui: state.rubro_ui,
      region: state.region,
      tipo_empresa: state.tipo_empresa,
      tramo_trabajadores: state.tramo_trabajadores,
      rol_usuario: state.rol_usuario,
    });
    detenerAnimacionCarga();
    await mostrarResultados(reporte, esVideo);
  } catch (err) {
    detenerAnimacionCarga();
    mostrarError(
      err.message || "Ocurrió un problema al analizar la evidencia.",
      err.retryable ? ejecutarAnalisis : null
    );
  }
}

function enlazarEventos() {
  els.errorCloseBtn.addEventListener("click", limpiarError);
  els.errorRetryBtn.addEventListener("click", () => {
    const action = lastRetryAction;
    limpiarError();
    if (typeof action === "function") {
      action();
    }
  });

  els.stepperItems.forEach((item) => {
    item.querySelector(".step-btn").addEventListener("click", () => {
      const target = Number(item.dataset.step);
      if (target === 3 && !state.reporte) {
        return;
      }
      if (!state.isLoading) {
        irAPaso(target);
      }
    });
  });

  els.rolUsuarioGroup?.addEventListener("change", (e) => {
    if (e.target.name === "rol_usuario") {
      state.rol_usuario = e.target.value;
      marcarRadioVisual(els.rolUsuarioGroup, ".option-card");
      actualizarBadgeRol();
    }
  });

  els.rubrosGrid.addEventListener("change", (e) => {
    if (e.target.name === "rubro_ui") {
      state.rubro_ui = e.target.value;
      marcarRadioVisual(els.rubrosGrid, ".rubro-card");
      inclusivo?.syncPerfil();
    }
  });

  els.regionSelect.addEventListener("change", () => {
    state.region = els.regionSelect.value;
    inclusivo?.syncPerfil();
  });

  els.tipoEmpresaGroup.addEventListener("change", (e) => {
    if (e.target.name === "tipo_empresa") {
      state.tipo_empresa = e.target.value;
      marcarRadioVisual(els.tipoEmpresaGroup, ".option-card");
    }
  });

  els.tramosGroup.addEventListener("change", (e) => {
    if (e.target.name === "tramo_trabajadores") {
      state.tramo_trabajadores = e.target.value;
      marcarRadioVisual(els.tramosGroup, ".chip-card");
    }
  });

  els.modeTabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!btn.disabled) {
        cambiarPestanaModo(btn.dataset.modeTab);
      }
    });
  });

  els.fotoInput.addEventListener("change", manejarSeleccionFoto);
  els.btnEvAudioRecord?.addEventListener("click", iniciarGrabacionAudioEvidencia);
  els.btnEvAudioStop?.addEventListener("click", detenerGrabacionAudioEvidencia);
  els.evAudioInput?.addEventListener("change", (e) => {
    const f = e.target.files?.[0];
    if (f) {
      setEvidenciaAudio(f, f.name || "audio.mp3");
    }
  });
  els.btnEvAudioClear?.addEventListener("click", limpiarEvidenciaAudio);

  els.stickyBack.addEventListener("click", () => {
    if (state.currentStep > 1 && !state.isLoading) {
      irAPaso(state.currentStep - 1);
    }
  });

  els.stickyPrimary.addEventListener("click", () => {
    if (state.currentStep === 1) {
      irAPaso(2);
    } else if (state.currentStep === 2) {
      if (state.activeModeTab === "vigia") {
        vigia?.analyzeFocusedNow();
      } else if (state.activeModeTab === "inclusivo") {
        inclusivo?.submitActive();
      } else {
        ejecutarAnalisis();
      }
    } else {
      irAPaso(2);
    }
  });

  els.btnOtraFotoTop.addEventListener("click", () => irAPaso(2));
  els.btnReintentarFoto.addEventListener("click", () => irAPaso(2));

  els.btnToggleBoxes.addEventListener("click", () => {
    state.boxesVisible = !state.boxesVisible;
    overlay?.setVisible(state.boxesVisible);
    els.btnToggleBoxes.textContent = state.boxesVisible ? "Ocultar recuadros" : "Mostrar recuadros";
  });

  els.hallazgosLista.addEventListener("click", (e) => {
    const seekBtn = e.target.closest("[data-seek-sec]");
    if (seekBtn && els.reporteVideoPlayer) {
      const sec = Number(seekBtn.dataset.seekSec || 0);
      els.reporteVideoPlayer.currentTime = Math.max(0, sec);
      els.reporteVideoPlayer.play().catch(() => {});
      els.visorCard.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    const focusBtn = e.target.closest("[data-focus-id]");
    if (focusBtn) {
      const id = focusBtn.dataset.focusId;
      state.selectedId = id;
      overlay?.select(id);
      refrescarHallazgosYTabla();
      els.visorCard.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    const dismissBtn = e.target.closest("[data-dismiss-id]");
    if (dismissBtn) {
      const id = dismissBtn.dataset.dismissId;
      if (state.dismissedIds.has(id)) {
        state.dismissedIds.delete(id);
      } else {
        state.dismissedIds.add(id);
      }
      refrescarHallazgosYTabla();
    }
  });

  els.btnImprimir.addEventListener("click", () => window.print());
  els.btnDescargarCsv.addEventListener("click", () => {
    if (state.reporte) {
      descargarPreIpercCSV(state.reporte, state.dismissedIds);
    }
  });
}

async function cargarCatalogosIniciales() {
  try {
    const catalogos = await obtenerCatalogos();
    renderCatalogos(catalogos);
  } catch (err) {
    mostrarError(
      err.message || "No se pudo conectar con el servidor de PrevénMYPE.",
      err.retryable ? cargarCatalogosIniciales : null
    );
  }
}

async function init() {
  overlay = new CanvasOverlay(els.overlayCanvas, enfocarTarjetaHallazgo);
  vigia = new VigiaController(
    {
      statusBar: document.getElementById("vigia-status-bar"),
      statusText: document.getElementById("vigia-status-text"),
      agentNarrative: document.getElementById("vigia-agent-narrative"),
      agentTrace: document.getElementById("vigia-agent-trace"),
      activeCount: document.getElementById("vigia-active-count"),
      physicalCount: document.getElementById("vigia-physical-count"),
      channelChips: document.getElementById("vigia-channel-chips"),
      btnAdd: document.getElementById("btn-vigia-add"),
      btnRemove: document.getElementById("btn-vigia-remove"),
      btnStopAll: document.getElementById("btn-vigia-stop-all"),
      btnViewFocused: document.getElementById("btn-view-focused"),
      btnViewMosaic: document.getElementById("btn-view-mosaic"),
      stageSlot: document.getElementById("vigia-stage-slot"),
      stagesHost: document.getElementById("vigia-stages-host"),
      bgDock: document.getElementById("vigia-bg-dock"),
      btnCamera: document.getElementById("btn-vigia-camera"),
      videoInput: document.getElementById("vigia-video-input"),
      btnStop: document.getElementById("btn-vigia-stop"),
      btnNow: document.getElementById("btn-vigia-now"),
      cameraNameInput: document.getElementById("vigia-camera-name"),
      deviceSelect: document.getElementById("vigia-device-select"),
      autoScanToggle: document.getElementById("vigia-autoscan-toggle"),
      intervalSelect: document.getElementById("vigia-interval-select"),
      btnMute: document.getElementById("btn-vigia-mute"),
      quotaHint: document.getElementById("vigia-quota-hint"),
      liveCount: document.getElementById("vigia-live-count"),
      liveList: document.getElementById("vigia-live-list"),
      alertBanner: document.getElementById("vigia-alert-banner"),
      alertBadges: document.getElementById("vigia-alert-badges"),
      alertTitle: document.getElementById("vigia-alert-title"),
      alertDesc: document.getElementById("vigia-alert-desc"),
      alertAction: document.getElementById("vigia-alert-action"),
      btnAtendida: document.getElementById("btn-vigia-atendida"),
      btnFalsa: document.getElementById("btn-vigia-falsa"),
      insuficienteBox: document.getElementById("vigia-insuficiente-box"),
      insuficienteMsg: document.getElementById("vigia-insuficiente-msg"),
      supervisorLink: document.getElementById("supervisor-link"),
      btnCopySupervisor: document.getElementById("btn-copy-supervisor"),
      logList: document.getElementById("vigia-log-list"),
      btnVerPlan: document.getElementById("btn-vigia-ver-plan"),
    },
    () => ({
      rubro_ui: state.rubro_ui,
      region: state.region,
      tipo_empresa: state.tipo_empresa,
      tramo_trabajadores: state.tramo_trabajadores,
      rol_usuario: state.rol_usuario,
    }),
    async (reporte, snapshotUrl) => {
      state.vigiaSnapshotUrl = snapshotUrl;
      await mostrarResultados(reporte);
    },
    (msg) => mostrarError(msg),
    () => {
      actualizarStickyFooter();
      actualizarDockSegundoPlano();
    }
  );

  els.btnBgVerCamaras.addEventListener("click", () => {
    irAPaso(2);
    cambiarPestanaModo("vigia");
  });
  els.btnBgDetenerTodas.addEventListener("click", () => {
    vigia?.stopAll();
    actualizarDockSegundoPlano();
  });

  inclusivo = new InclusivoController(
    {
      btnSubVoz: document.getElementById("btn-sub-voz"),
      btnSubEntrevista: document.getElementById("btn-sub-entrevista"),
      btnIrEntrevista: document.getElementById("btn-ir-entrevista"),
      subVozPanel: document.getElementById("inclusivo-sub-voz"),
      subEntrevistaPanel: document.getElementById("inclusivo-sub-entrevista"),
      vozGuiaList: document.getElementById("voz-preguntas-guia"),
      btnRecord: document.getElementById("btn-voz-record"),
      btnStop: document.getElementById("btn-voz-stop"),
      timer: document.getElementById("voz-timer"),
      fileInput: document.getElementById("voz-file-input"),
      fileMeta: document.getElementById("voz-file-meta"),
      audioPlayer: document.getElementById("voz-audio-player"),
      btnAnalizarAudio: document.getElementById("btn-voz-analizar"),
      entrevistaList: document.getElementById("entrevista-preguntas-list"),
      btnRefrescarEntrevista: document.getElementById("btn-entrevista-refrescar"),
      btnEvaluarEntrevista: document.getElementById("btn-entrevista-evaluar"),
      loadingBox: document.getElementById("inclusivo-loading"),
    },
    () => ({
      rubro_ui: state.rubro_ui,
      region: state.region,
      tipo_empresa: state.tipo_empresa,
      tramo_trabajadores: state.tramo_trabajadores,
      rol_usuario: state.rol_usuario,
    }),
    () => {
      const found = state.catalogosRubros.find((r) => r.codigo === state.rubro_ui);
      return found?.preguntas_disparadoras || [];
    },
    async (reporte, optionalImageUrl) => {
      state.inclusivoSnapshotUrl = optionalImageUrl || null;
      await mostrarResultados(reporte);
    },
    (msg, retryFn) => mostrarError(msg, retryFn),
    actualizarStickyFooter,
    () => {
      const titles = [];
      for (const ch of vigia?.channels || []) {
        for (const h of ch.currentHallazgos || []) {
          if (h?.titulo) {
            titles.push(h.titulo);
          }
        }
      }
      return titles;
    }
  );

  agenteChat = new AgenteChatController(
    {
      fab: document.getElementById("btn-agente-fab"),
      backdrop: document.getElementById("agente-drawer-backdrop"),
      drawer: document.getElementById("agente-drawer"),
      btnClose: document.getElementById("btn-agente-close"),
      contextBadge: document.getElementById("agente-context-badge"),
      messagesList: document.getElementById("agente-messages-list"),
      typingStatus: document.getElementById("agente-typing-status"),
      quickChips: document.getElementById("agente-quick-chips"),
      form: document.getElementById("agente-form"),
      input: document.getElementById("agente-input"),
      btnVoice: document.getElementById("btn-agente-voice"),
      btnSend: document.getElementById("btn-agente-send"),
    },
    () => ({
      rubro_ui: state.rubro_ui,
      region: state.region,
      tipo_empresa: state.tipo_empresa,
      tramo_trabajadores: state.tramo_trabajadores,
      rol_usuario: state.rol_usuario,
    }),
    () => {
      const found = state.catalogosRubros.find((r) => r.codigo === state.rubro_ui);
      return found?.etiqueta || state.rubro_ui;
    },
    () => {
      const vigiaItems = vigia?.getActiveHallazgoSummaries() || [];
      if (vigiaItems.length > 0) {
        return vigiaItems;
      }
      if (state.reporte?.hallazgos?.length) {
        return state.reporte.hallazgos.map(
          (h) => `${h.gravedad_sunafil}: ${h.titulo} — ${h.accion_correctiva}`
        );
      }
      return [];
    }
  );

  enlazarEventos();
  actualizarStickyFooter();
  agenteChat.setAvailable(false);
  await cargarCatalogosIniciales();
  inclusivo.syncPerfil();
}

init();
