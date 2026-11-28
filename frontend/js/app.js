/**
 * Orquestador principal de la interfaz móvil HCI de PrevénMYPE (Corte 2).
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

const ICONOS_RUBRO = {
  taller_mecanico: "🔧",
  carpinteria: "🪚",
  cocina_restaurante: "🍳",
  bodega_almacen: "📦",
  construccion: "🏗️",
  otro: "🏪",
};

const state = {
  currentStep: 1,
  rubro_ui: "taller_mecanico",
  region: "LIMA",
  tipo_empresa: "micro_remype",
  tramo_trabajadores: "1-10",
  fotoComprimida: null,
  reporte: null,
  dismissedIds: new Set(),
  selectedId: null,
  boxesVisible: true,
  isLoading: false,
};

let overlay = null;
let loadingTimer = null;
let lastRetryAction = null;

const els = {
  stepperItems: document.querySelectorAll(".step-item"),
  stepPanels: document.querySelectorAll(".step-panel"),
  rubrosGrid: document.getElementById("rubros-grid"),
  regionSelect: document.getElementById("region-select"),
  tipoEmpresaGroup: document.getElementById("tipo-empresa-group"),
  tramosGroup: document.getElementById("tramos-group"),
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
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function actualizarStickyFooter() {
  if (state.currentStep === 1) {
    els.stickyBack.classList.add("is-hidden");
    els.stickyPrimary.textContent = "Continuar a revisar mi local";
    els.stickyPrimary.disabled = false;
  } else if (state.currentStep === 2) {
    els.stickyBack.classList.remove("is-hidden");
    els.stickyBack.disabled = state.isLoading;
    els.stickyPrimary.textContent = state.isLoading ? "Analizando foto..." : "Analizar foto ahora";
    els.stickyPrimary.disabled = state.isLoading || !state.fotoComprimida;
  } else {
    els.stickyBack.classList.remove("is-hidden");
    els.stickyBack.disabled = false;
    els.stickyPrimary.textContent = "Analizar otra foto";
    els.stickyPrimary.disabled = false;
  }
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
  if (rubros.length > 0) {
    state.rubro_ui = rubros[0].codigo;
    els.rubrosGrid.innerHTML = rubros
      .map(
        (r, idx) => `
        <label class="rubro-card ${idx === 0 ? "is-selected" : ""}">
          <input type="radio" name="rubro_ui" value="${r.codigo}" ${idx === 0 ? "checked" : ""}>
          <span class="rubro-icon" aria-hidden="true">${ICONOS_RUBRO[r.codigo] || "🏪"}</span>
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
  els.insuficientePanel.classList.toggle("is-hidden", !esInsuficiente);
  els.visorCard.classList.toggle("is-hidden", esInsuficiente);
  els.hallazgosSection.classList.toggle("is-hidden", esInsuficiente);

  if (esInsuficiente) {
    els.insuficienteMensaje.textContent = reporte.mensaje_calidad;
  } else if (state.fotoComprimida?.previewUrl) {
    els.resumenEspacioText.textContent = reporte.resumen_espacio;
    await overlay.load(state.fotoComprimida.previewUrl, reporte.hallazgos);
  }

  renderResumenImpacto(els.resumenImpacto, reporte);
  renderObligaciones(els.obligacionesSection, reporte.obligaciones_mype);
  refrescarHallazgosYTabla();
  irAPaso(3);
  if (!esInsuficiente) {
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
    const reporte = await analizarVisual({
      imagenBlob: state.fotoComprimida.blob,
      filename: state.fotoComprimida.filename,
      rubro_ui: state.rubro_ui,
      region: state.region,
      tipo_empresa: state.tipo_empresa,
      tramo_trabajadores: state.tramo_trabajadores,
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
    }
  });

  els.regionSelect.addEventListener("change", () => {
    state.region = els.regionSelect.value;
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
      ejecutarAnalisis();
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
  enlazarEventos();
  actualizarStickyFooter();
  await cargarCatalogosIniciales();
}

init();
