/**
 * Orquestador principal de la interfaz móvil HCI de PrevénMYPE (MVP v1.0 — Cortes 1–3B).
 */

import { analizarVisual, comprimirImagen, obtenerCatalogos } from "/static/js/api_client.js";
import { CanvasOverlay } from "/static/js/canvas_overlay.js";
import {
  descargarPreIpercCSV,
  renderHallazgos,
  renderObligaciones,
  renderPreIPERC,
  renderResumenImpacto,
} from "/static/js/reporte_ui.js";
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
  rubro_ui: "taller_mecanico",
  region: "LIMA",
  tipo_empresa: "micro_remype",
  tramo_trabajadores: "1-10",
  fotoComprimida: null,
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
let loadingTimer = null;
let lastRetryAction = null;

const els = {
  stepperItems: document.querySelectorAll(".step-item"),
  stepPanels: document.querySelectorAll(".step-panel"),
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
      els.stickyPrimary.textContent = state.isLoading ? "Analizando foto..." : "Analizar foto ahora";
      els.stickyPrimary.disabled = state.isLoading || !state.fotoComprimida;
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
    state.selectedId
  );
  renderPreIPERC(els.ipercTbody, state.reporte.pre_iperc, state.dismissedIds);
  overlay?.setDismissed(state.dismissedIds);
}

async function mostrarResultados(reporte) {
  state.reporte = reporte;
  state.dismissedIds = new Set();
  state.selectedId = null;
  state.boxesVisible = true;
  els.btnToggleBoxes.textContent = "Ocultar recuadros";

  els.reporteSubtitulo.textContent = `${reporte.resumen_mtpe.rubro_etiqueta} · ${reporte.perfil.region} · ${reporte.perfil.tramo_trabajadores} trabajadores`;
  els.printMeta.textContent = `Rubro: ${reporte.resumen_mtpe.rubro_etiqueta} | Región: ${reporte.perfil.region} | Trabajadores: ${reporte.perfil.tramo_trabajadores} | Fecha: ${new Date().toLocaleDateString("es-PE")}`;
  els.avisoLimitesText.textContent = reporte.aviso_limites;
  els.printDisclaimer.textContent = reporte.aviso_limites;

  const esInsuficiente = reporte.calidad_imagen === "INSUFICIENTE";
  const imagenUrl =
    state.activeModeTab === "vigia"
      ? state.vigiaSnapshotUrl
      : state.activeModeTab === "inclusivo"
      ? state.inclusivoSnapshotUrl
      : state.fotoComprimida?.previewUrl;

  const mostrarVisor = !esInsuficiente && Boolean(imagenUrl);
  els.insuficientePanel.classList.toggle("is-hidden", !esInsuficiente);
  els.visorCard.classList.toggle("is-hidden", !mostrarVisor);
  els.hallazgosSection.classList.toggle("is-hidden", esInsuficiente);

  if (esInsuficiente) {
    els.insuficienteMensaje.textContent = reporte.mensaje_calidad;
  } else if (mostrarVisor) {
    els.resumenEspacioText.textContent = reporte.resumen_espacio;
    await overlay.load(imagenUrl, reporte.hallazgos);
  }

  renderResumenImpacto(els.resumenImpacto, reporte);
  renderObligaciones(els.obligacionesSection, reporte.obligaciones_mype);
  refrescarHallazgosYTabla();
  irAPaso(3);
  if (mostrarVisor) {
    overlay?.draw();
  }
}

async function manejarSeleccionFoto(event) {
  limpiarError();
  const file = event.target.files?.[0];
  if (!file) {
    return;
  }
  try {
    if (state.fotoComprimida?.previewUrl) {
      URL.revokeObjectURL(state.fotoComprimida.previewUrl);
    }
    const comprimida = await comprimirImagen(file, 1280, 0.82);
    state.fotoComprimida = comprimida;
    els.fotoPreview.src = comprimida.previewUrl;
    els.previewWrapper.classList.remove("is-hidden");
    const kb = Math.round(comprimida.sizeBytes / 1024);
    els.fotoMeta.textContent = `Foto lista: ${comprimida.width}x${comprimida.height} px (${kb} KB)`;
    actualizarStickyFooter();
  } catch (err) {
    mostrarError(err.message || "No se pudo procesar la foto seleccionada.");
  }
}

async function ejecutarAnalisis() {
  limpiarError();
  if (!state.fotoComprimida) {
    mostrarError("Primero toma o selecciona una foto del local.");
    return;
  }
  iniciarAnimacionCarga();
  try {
    state.vigiaSnapshotUrl = null;
    const reporte = await analizarVisual({
      imagenBlob: state.fotoComprimida.blob,
      filename: state.fotoComprimida.filename,
      rubro_ui: state.rubro_ui,
      region: state.region,
      tipo_empresa: state.tipo_empresa,
      tramo_trabajadores: state.tramo_trabajadores,
      origen: "foto",
    });
    detenerAnimacionCarga();
    await mostrarResultados(reporte);
  } catch (err) {
    detenerAnimacionCarga();
    mostrarError(
      err.message || "Ocurrió un problema al analizar la foto.",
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
      fotoInput: document.getElementById("voz-foto-input"),
      fotoMeta: document.getElementById("voz-foto-meta"),
      btnAnalizarAudio: document.getElementById("btn-voz-analizar"),
      entrevistaList: document.getElementById("entrevista-preguntas-list"),
      btnEvaluarEntrevista: document.getElementById("btn-entrevista-evaluar"),
      loadingBox: document.getElementById("inclusivo-loading"),
    },
    () => ({
      rubro_ui: state.rubro_ui,
      region: state.region,
      tipo_empresa: state.tipo_empresa,
      tramo_trabajadores: state.tramo_trabajadores,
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
    actualizarStickyFooter
  );

  enlazarEventos();
  actualizarStickyFooter();
  await cargarCatalogosIniciales();
  inclusivo.syncPerfil();
}

init();
