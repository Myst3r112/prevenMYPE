/**
 * Controlador Multicámara del Modo Vigía Continuo (hasta 4 canales simultáneos):
 * - Vigilancia persistente en segundo plano (nunca se detiene al cambiar de pestaña o paso)
 * - Cada canal tiene su propio <video>, <canvas> box_2d, fuente (webcam o MP4/WebM), camara_id,
 *   compuerta 64x64 px (con refresco cada 3 ciclos si hay alerta activa) y candado in-flight
 * - Vista enfocada (1 grande) y Vista mosaico (grilla 2x2 CCTV)
 * - Sincronización cada 4s con /api/alertas (RAM) y bitácora unificada multi-canal
 */

import {
  actualizarEstadoAlerta,
  analizarVisual,
  obtenerAlertas,
} from "/static/js/api_client.js";

const COLORES_VIGIA = {
  MUY_GRAVE: { stroke: "#dc2626", fill: "rgba(153, 27, 27, 0.22)", badge: "#991b1b", label: "▲ MUY GRAVE" },
  GRAVE: { stroke: "#ea580c", fill: "rgba(154, 52, 18, 0.20)", badge: "#9a3412", label: "● GRAVE" },
  LEVE: { stroke: "#64748b", fill: "rgba(51, 65, 85, 0.16)", badge: "#334155", label: "■ LEVE" },
};

const MAX_CAMARAS = 4;
const COOLDOWN_MS = 60 * 1000;
const MUTE_MS = 10 * 60 * 1000;

export class VigiaController {
  constructor(els, getPerfil, onVerPlanCompleto, onError, onStateChange) {
    this.els = els;
    this.getPerfil = getPerfil;
    this.onVerPlanCompleto = onVerPlanCompleto;
    this.onError = onError;
    this.onStateChange = onStateChange;

    this.channels = [];
    this.focusedId = null;
    this.nextSeq = 1;
    this.viewMode = "focused"; // "focused" | "mosaic"
    this.physicalDevices = [];
    this.cooldownByCategory = new Map();
    this.mutedUntil = 0;
    this.logEntries = [];
    this.syncId = null;

    this._bindEvents();
    this._syncSupervisorUrl();
    this.addChannel("CAM 01 · Área principal");
    this._enumerateCameras();
    this._startSyncPolling();
  }

  _syncSupervisorUrl() {
    const fullUrl = `${window.location.origin}/supervisor`;
    this.els.supervisorLink.href = "/supervisor";
    this.els.supervisorLink.textContent = fullUrl;
  }

  async _enumerateCameras() {
    if (!navigator.mediaDevices?.enumerateDevices) {
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      this.physicalDevices = devices.filter((d) => d.kind === "videoinput");
      if (this.els.physicalCount) {
        this.els.physicalCount.textContent = String(this.physicalDevices.length);
      }
      this._renderDeviceSelect();
    } catch {
      // Ignorar si el navegador restringe dispositivos antes de permiso
    }
  }

  _renderDeviceSelect() {
    if (!this.els.deviceSelect) {
      return;
    }
    const ch = this.getFocusedChannel();
    const current = ch?.deviceId || "";
    const options = ['<option value="">Cámara predeterminada</option>'];
    this.physicalDevices.forEach((dev, idx) => {
      const label = dev.label || `Cámara ${idx + 1}`;
      const sel = dev.deviceId === current ? "selected" : "";
      options.push(`<option value="${this._esc(dev.deviceId)}" ${sel}>${this._esc(label)}</option>`);
    });
    this.els.deviceSelect.innerHTML = options.join("");
  }

  _bindEvents() {
    this.els.btnAdd.addEventListener("click", () => this.addChannel());
    this.els.btnRemove.addEventListener("click", () => {
      if (this.focusedId) {
        this.removeChannel(this.focusedId);
      }
    });
    this.els.btnStopAll.addEventListener("click", () => this.stopAll());

    this.els.btnViewFocused.addEventListener("click", () => this.setViewMode("focused"));
    this.els.btnViewMosaic.addEventListener("click", () => this.setViewMode("mosaic"));

    this.els.channelChips.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-channel-id]");
      if (chip) {
        this.selectChannel(chip.dataset.channelId);
      }
    });

    this.els.btnCamera.addEventListener("click", () => {
      const ch = this.getFocusedChannel();
      if (ch) {
        this.startCamera(ch);
      }
    });
    this.els.videoInput.addEventListener("change", (e) => {
      const ch = this.getFocusedChannel();
      if (ch) {
        this.startTestVideo(ch, e);
      }
      e.target.value = "";
    });
    this.els.btnStop.addEventListener("click", () => {
      const ch = this.getFocusedChannel();
      if (ch) {
        this.stopChannel(ch);
      }
    });
    this.els.btnNow.addEventListener("click", () => this.analyzeFocusedNow());

    if (this.els.cameraNameInput) {
      this.els.cameraNameInput.addEventListener("input", () => {
        const ch = this.getFocusedChannel();
        if (!ch) {
          return;
        }
        ch.nombre = this.els.cameraNameInput.value.trim() || ch.defaultName;
        ch.titleEl.textContent = ch.nombre;
        this._renderChips();
      });
    }

    if (this.els.deviceSelect) {
      this.els.deviceSelect.addEventListener("change", () => {
        const ch = this.getFocusedChannel();
        if (!ch) {
          return;
        }
        ch.deviceId = this.els.deviceSelect.value;
        if (ch.stream && ch.isActive) {
          this.startCamera(ch);
        }
      });
    }

    this.els.autoScanToggle.addEventListener("change", () => this._onAutoScanToggle());
    this.els.intervalSelect.addEventListener("change", () => {
      this.channels.forEach((ch) => this._rescheduleLoop(ch));
    });
    this.els.btnMute.addEventListener("click", () => this._toggleMute());

    this.els.btnAtendida.addEventListener("click", () => this._marcarAlertaFocused("ATENDIDA"));
    this.els.btnFalsa.addEventListener("click", () => this._marcarAlertaFocused("FALSA_ALARMA"));
    this.els.btnVerPlan.addEventListener("click", () => {
      const ch = this.getFocusedChannel();
      if (ch?.lastReporte) {
        this.onVerPlanCompleto(ch.lastReporte, ch.lastSnapshotUrl);
      }
    });

    this.els.btnCopySupervisor.addEventListener("click", async () => {
      const fullUrl = `${window.location.origin}/supervisor`;
      try {
        await navigator.clipboard.writeText(fullUrl);
        this.els.btnCopySupervisor.textContent = "¡Copiado!";
        window.setTimeout(() => {
          this.els.btnCopySupervisor.textContent = "Copiar enlace";
        }, 1800);
      } catch {
        this.onError(`Copia manualmente este enlace: ${fullUrl}`);
      }
    });

    window.addEventListener("resize", () => this.channels.forEach((ch) => this._drawOverlay(ch)));
  }

  getFocusedChannel() {
    return this.channels.find((c) => c.id === this.focusedId) || this.channels[0] || null;
  }

  getActiveCount() {
    return this.channels.filter((c) => c.isActive).length;
  }

  hasActiveAlert() {
    return this.channels.some((c) => c.isActive && Boolean(c.currentAlertId));
  }

  getActiveHallazgoSummaries() {
    const out = [];
    for (const ch of this.channels) {
      for (const h of ch.currentHallazgos || []) {
        out.push(`[${ch.nombre}] ${h.gravedad_sunafil}: ${h.titulo} — ${h.accion_correctiva}`);
      }
    }
    return out;
  }

  setBackgroundMode(isBackground) {
    const host = this.els.stagesHost;
    const target = isBackground ? this.els.bgDock : this.els.stageSlot;
    if (host && target && host.parentElement !== target) {
      target.appendChild(host);
      if (!isBackground) {
        window.requestAnimationFrame(() => this.channels.forEach((ch) => this._drawOverlay(ch)));
      }
    }
  }

  setViewMode(mode) {
    this.viewMode = mode === "mosaic" ? "mosaic" : "focused";
    const isMosaic = this.viewMode === "mosaic";
    this.els.stagesHost.classList.toggle("mode-mosaic", isMosaic);
    this.els.stagesHost.classList.toggle("mode-focused", !isMosaic);
    this.els.btnViewFocused.classList.toggle("is-active", !isMosaic);
    this.els.btnViewFocused.setAttribute("aria-pressed", !isMosaic ? "true" : "false");
    this.els.btnViewMosaic.classList.toggle("is-active", isMosaic);
    this.els.btnViewMosaic.setAttribute("aria-pressed", isMosaic ? "true" : "false");
    window.requestAnimationFrame(() => this.channels.forEach((ch) => this._drawOverlay(ch)));
  }

  addChannel(customName = null) {
    if (this.channels.length >= MAX_CAMARAS) {
      return null;
    }
    const seq = this.nextSeq++;
    const code = `CAM 0${seq}`;
    const defaultName = customName || (seq === 1 ? "CAM 01 · Área principal" : `${code} · Zona ${seq}`);

    const tile = document.createElement("div");
    tile.className = "vigia-cam-tile";
    tile.innerHTML = `
      <div class="vigia-tile-header">
        <span class="vigia-tile-title">${this._esc(defaultName)}</span>
        <span class="vigia-tile-badge">En espera</span>
      </div>
      <div class="vigia-tile-media">
        <video class="vigia-tile-video" autoplay muted playsinline></video>
        <canvas class="vigia-tile-overlay" aria-label="Detecciones de ${this._esc(defaultName)}"></canvas>
        <div class="vigia-empty-stage">
          <p>Enciende una cámara o carga un video de prueba para este canal.</p>
        </div>
      </div>
    `;

    const gateCanvas = document.createElement("canvas");
    gateCanvas.width = 64;
    gateCanvas.height = 64;

    const captureCanvas = document.createElement("canvas");

    const ch = {
      id: `ch-${seq}`,
      code,
      defaultName,
      nombre: defaultName,
      deviceId: "",
      tile,
      titleEl: tile.querySelector(".vigia-tile-title"),
      badgeEl: tile.querySelector(".vigia-tile-badge"),
      video: tile.querySelector(".vigia-tile-video"),
      overlay: tile.querySelector(".vigia-tile-overlay"),
      emptyStage: tile.querySelector(".vigia-empty-stage"),
      gateCanvas,
      gateCtx: gateCanvas.getContext("2d", { willReadFrequently: true }),
      captureCanvas,
      captureCtx: captureCanvas.getContext("2d"),
      stream: null,
      videoObjectUrl: null,
      isActive: false,
      inFlight: false,
      activeController: null,
      timerId: null,
      lastLumaVector: null,
      staticSkipCount: 0,
      lastReporte: null,
      lastSnapshotUrl: null,
      currentAlertId: null,
      currentHallazgos: [],
      prevHallazgoTitles: [],
      agentNarrative: "Agente en espera: enciende la cámara o carga un video para vigilar esta zona.",
      lastTrace: "",
      statusMode: "idle",
      statusText: "VIGILANDO (sin cambios)",
      quotaHint: "Vigilancia continua activada (cada 4 s). Inicia cámara o video en este canal.",
      insuficienteMsg: "",
    };

    tile.addEventListener("click", () => this.selectChannel(ch.id));
    ch.video.addEventListener("loadedmetadata", () => this._drawOverlay(ch));
    ch.video.addEventListener("playing", () => this.onStateChange?.());

    this.channels.push(ch);
    this.els.stagesHost.appendChild(tile);
    this.selectChannel(ch.id);
    return ch;
  }

  removeChannel(id) {
    if (this.channels.length <= 1) {
      return;
    }
    const idx = this.channels.findIndex((c) => c.id === id);
    if (idx === -1) {
      return;
    }
    const ch = this.channels[idx];
    this.stopChannel(ch);
    ch.tile.remove();
    this.channels.splice(idx, 1);

    if (this.focusedId === id) {
      const next = this.channels[Math.max(0, idx - 1)] || this.channels[0];
      this.selectChannel(next.id);
    } else {
      this._renderGlobalControls();
    }
  }

  selectChannel(id) {
    const ch = this.channels.find((c) => c.id === id);
    if (!ch) {
      return;
    }
    this.focusedId = id;
    this.channels.forEach((c) => c.tile.classList.toggle("is-focused", c.id === id));
    this._syncFocusedUI();
    window.requestAnimationFrame(() => this.channels.forEach((c) => this._drawOverlay(c)));
  }

  _syncFocusedUI() {
    const ch = this.getFocusedChannel();
    this._renderGlobalControls();
    this._renderChips();
    if (!ch) {
      return;
    }

    if (this.els.cameraNameInput) {
      this.els.cameraNameInput.value = ch.nombre;
    }
    this._renderDeviceSelect();

    this.els.btnStop.classList.toggle("is-hidden", !ch.isActive);
    this.els.btnNow.disabled = !ch.isActive || ch.inFlight;
    this._setStatusBar(ch.statusMode, `${ch.nombre} · ${ch.statusText}`);
    this.els.quotaHint.textContent = ch.quotaHint;
    this.els.btnVerPlan.disabled = !ch.lastReporte;

    if (ch.insuficienteMsg) {
      this.els.insuficienteBox.classList.remove("is-hidden");
      this.els.insuficienteMsg.textContent = ch.insuficienteMsg;
    } else {
      this.els.insuficienteBox.classList.add("is-hidden");
    }

    const critico = ch.currentHallazgos.find(
      (h) => h.gravedad_sunafil === "MUY_GRAVE" || h.gravedad_sunafil === "GRAVE"
    );
    if (critico && ch.currentAlertId) {
      this._mostrarBannerCritico(critico);
    } else {
      this.els.alertBanner.classList.add("is-hidden");
    }

    this._renderLiveHallazgos(ch);
    this._renderAgentBar(ch);
    this.onStateChange?.();
  }

  _renderAgentBar(ch) {
    if (this.els.agentNarrative) {
      this.els.agentNarrative.textContent =
        ch?.agentNarrative ||
        "Agente en espera: enciende la cámara o carga un video para vigilar esta zona.";
    }
    if (this.els.agentTrace) {
      this.els.agentTrace.textContent = ch?.lastTrace || "";
      this.els.agentTrace.classList.toggle("is-hidden", !ch?.lastTrace);
    }
  }

  _renderGlobalControls() {
    const activeCount = this.getActiveCount();
    if (this.els.activeCount) {
      this.els.activeCount.textContent = String(activeCount);
    }
    this.els.btnAdd.disabled = this.channels.length >= MAX_CAMARAS;
    this.els.btnRemove.classList.toggle("is-hidden", this.channels.length <= 1);
    this.els.btnStopAll.classList.toggle("is-hidden", activeCount === 0);
  }

  _renderChips() {
    this.els.channelChips.innerHTML = this.channels
      .map((ch) => {
        const activeCls = ch.id === this.focusedId ? "is-active" : "";
        const dotCls = ch.currentAlertId
          ? "dot-alert"
          : ch.isActive
          ? "dot-live"
          : "";
        return `
          <button type="button" class="vigia-chip ${activeCls}" data-channel-id="${this._esc(ch.id)}">
            <span class="chip-dot ${dotCls}" aria-hidden="true"></span>
            <span>${this._esc(ch.nombre)}</span>
          </button>
        `;
      })
      .join("");
  }

  _setStatusBar(mode, text) {
    const bar = this.els.statusBar;
    bar.classList.remove("status-idle", "status-scanning", "status-alert", "status-blocked");
    bar.classList.add(`status-${mode}`);
    this.els.statusText.textContent = text;
  }

  _updateChannelStatus(ch, mode, text, badgeText = null) {
    ch.statusMode = mode;
    ch.statusText = text;
    ch.tile.classList.toggle("has-alert", mode === "alert");
    if (badgeText !== null) {
      ch.badgeEl.textContent = badgeText;
    } else if (!ch.isActive) {
      ch.badgeEl.textContent = "En espera";
    } else if (mode === "alert") {
      ch.badgeEl.textContent = "ALERTA";
    } else if (mode === "scanning") {
      ch.badgeEl.textContent = "Revisando...";
    } else {
      ch.badgeEl.textContent = "En vivo";
    }

    if (ch.id === this.focusedId) {
      this._setStatusBar(mode, `${ch.nombre} · ${text}`);
    }
    this._renderChips();
    this.onStateChange?.();
  }

  _toggleMute() {
    const now = Date.now();
    if (this.mutedUntil > now) {
      this.mutedUntil = 0;
      this.els.btnMute.textContent = "Silenciar sonido 10 min";
      this.els.btnMute.setAttribute("aria-pressed", "false");
    } else {
      this.mutedUntil = now + MUTE_MS;
      this.els.btnMute.textContent = "Sonido silenciado (10 min) · Activar";
      this.els.btnMute.setAttribute("aria-pressed", "true");
      window.speechSynthesis?.cancel();
    }
  }

  async startCamera(ch) {
    this.stopChannel(ch);
    if (!navigator.mediaDevices?.getUserMedia) {
      this.onError("Tu navegador no permite abrir la cámara aquí. Usa 'Cargar video de prueba (.mp4/.webm)'.");
      return;
    }
    try {
      const videoConstraint = ch.deviceId
        ? { deviceId: { exact: ch.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } };
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraint,
        audio: false,
      });
      ch.stream = stream;
      ch.video.srcObject = stream;
      ch.video.loop = false;
      await ch.video.play();
      await this._enumerateCameras();
      this._onSourceReady(ch);
    } catch {
      this._updateChannelStatus(ch, "blocked", "CÁMARA OBSTRUIDA / SIN LUZ O RED", "Sin permiso");
      this.onError("No pudimos acceder a la cámara. Revisa el permiso o usa un video de prueba.");
    }
  }

  async startTestVideo(ch, event) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    this.stopChannel(ch);
    try {
      const video = ch.video;
      ch.videoObjectUrl = URL.createObjectURL(file);
      video.srcObject = null;
      video.src = ch.videoObjectUrl;
      video.loop = true;
      video.muted = true;

      await new Promise((resolve, reject) => {
        if (video.readyState >= 2) {
          resolve();
          return;
        }
        const onLoaded = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error("No se pudo cargar el video."));
        };
        const cleanup = () => {
          video.removeEventListener("loadeddata", onLoaded);
          video.removeEventListener("error", onError);
        };
        video.addEventListener("loadeddata", onLoaded);
        video.addEventListener("error", onError);
      });

      await video.play();
      if (video.currentTime < 0.3 && Number.isFinite(video.duration) && video.duration > 0.6) {
        await new Promise((resolve) => {
          const onSeeked = () => {
            video.removeEventListener("seeked", onSeeked);
            resolve();
          };
          video.addEventListener("seeked", onSeeked);
          video.currentTime = 0.5;
          window.setTimeout(() => {
            video.removeEventListener("seeked", onSeeked);
            resolve();
          }, 450);
        });
      } else {
        await new Promise((resolve) => window.setTimeout(resolve, 400));
      }

      this._onSourceReady(ch);
    } catch {
      this.onError("No se pudo reproducir el video seleccionado. Prueba con MP4 o WebM.");
    }
  }

  _onSourceReady(ch) {
    ch.isActive = true;
    ch.lastLumaVector = null;
    ch.staticSkipCount = 0;
    ch.insuficienteMsg = "";
    ch.emptyStage.classList.add("is-hidden");
    this._updateChannelStatus(ch, "idle", "VIGILANDO (sin cambios)", "En vivo");
    if (ch.id === this.focusedId) {
      this._syncFocusedUI();
    } else {
      this._renderGlobalControls();
      this.onStateChange?.();
    }
    window.setTimeout(() => {
      if (ch.isActive) {
        this.analyzeFrame(ch, true);
      }
    }, 500);
  }

  _onAutoScanToggle() {
    const enabled = this.els.autoScanToggle.checked;
    this.channels.forEach((ch) => {
      if (!ch.isActive) {
        return;
      }
      if (enabled) {
        ch.quotaHint = "Escaneo automático activado.";
        this._rescheduleLoop(ch);
      } else {
        if (ch.timerId !== null) {
          window.clearTimeout(ch.timerId);
          ch.timerId = null;
        }
        ch.quotaHint = "Escaneo automático apagado (modo manual).";
      }
    });
    this._syncFocusedUI();
  }

  stopChannel(ch) {
    ch.isActive = false;
    if (ch.activeController) {
      ch.activeController.abort();
      ch.activeController = null;
    }
    if (ch.timerId !== null) {
      window.clearTimeout(ch.timerId);
      ch.timerId = null;
    }
    if (ch.stream) {
      ch.stream.getTracks().forEach((t) => t.stop());
      ch.stream = null;
    }
    if (ch.videoObjectUrl) {
      URL.revokeObjectURL(ch.videoObjectUrl);
      ch.videoObjectUrl = null;
    }
    ch.video.pause();
    ch.video.srcObject = null;
    ch.video.removeAttribute("src");
    ch.emptyStage.classList.remove("is-hidden");
    ch.currentHallazgos = [];
    ch.prevHallazgoTitles = [];
    ch.currentAlertId = null;
    ch.agentNarrative = `Agente en ${ch.nombre}: vigilancia detenida en este canal.`;
    ch.lastTrace = "";
    this._drawOverlay(ch);
    this._updateChannelStatus(ch, "idle", "EN ESPERA", "En espera");
    if (ch.id === this.focusedId) {
      this._syncFocusedUI();
    } else {
      this._renderGlobalControls();
      this.onStateChange?.();
    }
  }

  stopAll() {
    this.channels.forEach((ch) => this.stopChannel(ch));
  }

  analyzeFocusedNow() {
    const ch = this.getFocusedChannel();
    if (ch) {
      this.analyzeFrame(ch, true);
    }
  }

  _rescheduleLoop(ch) {
    if (ch.timerId !== null) {
      window.clearTimeout(ch.timerId);
      ch.timerId = null;
    }
    if (!ch.isActive || ch.inFlight || !this.els.autoScanToggle.checked) {
      return;
    }
    const seconds = Number(this.els.intervalSelect.value || 4);
    ch.timerId = window.setTimeout(() => {
      if (ch.isActive && this.els.autoScanToggle.checked) {
        this.analyzeFrame(ch, false);
      }
    }, seconds * 1000);
  }

  _startSyncPolling() {
    if (this.syncId !== null) {
      window.clearInterval(this.syncId);
    }
    this.syncId = window.setInterval(() => this._syncAlertStates(), 4000);
  }

  async _syncAlertStates() {
    const canalesConAlerta = this.channels.filter((c) => Boolean(c.currentAlertId));
    if (canalesConAlerta.length === 0) {
      return;
    }
    try {
      const alertas = await obtenerAlertas();
      for (const ch of canalesConAlerta) {
        const match = alertas.find((a) => a.id_alerta === ch.currentAlertId);
        if (match && match.estado !== "ACTIVA") {
          this._resolverAlertaLocal(
            ch,
            match.estado === "ATENDIDA" ? "Marcada como atendida desde supervisor" : "Marcada como falsa alarma"
          );
        }
      }
    } catch {
      // Ignorar fallos silenciosos en segundo plano
    }
  }

  _resolverAlertaLocal(ch, nota) {
    ch.currentAlertId = null;
    ch.currentHallazgos = [];
    this._drawOverlay(ch);
    this._updateChannelStatus(ch, "idle", "VIGILANDO (sin cambios)");
    this._appendLog(ch.nombre, "INFO", nota);
    if (ch.id === this.focusedId) {
      this._syncFocusedUI();
    }
  }

  async _marcarAlertaFocused(estado) {
    const ch = this.getFocusedChannel();
    if (!ch) {
      return;
    }
    const id = ch.currentAlertId;
    if (!id) {
      this._resolverAlertaLocal(ch, "Alerta cerrada");
      return;
    }
    try {
      await actualizarEstadoAlerta(id, estado);
      this._resolverAlertaLocal(
        ch,
        estado === "ATENDIDA" ? "Alerta atendida" : "Descartada como falsa alarma"
      );
    } catch (err) {
      this.onError(err.message || "No se pudo actualizar la alerta.");
    }
  }

  _huboCambioSignificativo(ch) {
    const video = ch.video;
    if (!video.videoWidth || !video.videoHeight || !ch.gateCtx) {
      return false;
    }
    ch.gateCtx.drawImage(video, 0, 0, 64, 64);
    const data = ch.gateCtx.getImageData(0, 0, 64, 64).data;
    const totalPixels = 64 * 64;
    const luma = new Float32Array(totalPixels);
    for (let i = 0; i < totalPixels; i += 1) {
      const p = i * 4;
      luma[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }
    if (!ch.lastLumaVector) {
      ch.lastLumaVector = luma;
      return true;
    }
    let diffSum = 0;
    let changedPixels = 0;
    for (let i = 0; i < totalPixels; i += 1) {
      const d = Math.abs(luma[i] - ch.lastLumaVector[i]);
      diffSum += d;
      if (d > 18) {
        changedPixels += 1;
      }
    }
    const meanDiff = diffSum / totalPixels;
    const pctChanged = changedPixels / totalPixels;
    const changed = meanDiff >= 5.5 || pctChanged >= 0.06;
    if (changed) {
      ch.lastLumaVector = luma;
    }
    return changed;
  }

  _capturarFrameJpeg(ch) {
    const video = ch.video;
    const escala = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.max(1, Math.round(video.videoWidth * escala));
    const h = Math.max(1, Math.round(video.videoHeight * escala));
    ch.captureCanvas.width = w;
    ch.captureCanvas.height = h;
    ch.captureCtx.drawImage(video, 0, 0, w, h);
    const dataUrl = ch.captureCanvas.toDataURL("image/jpeg", 0.72);

    return new Promise((resolve, reject) => {
      ch.captureCanvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error("No se pudo capturar el fotograma actual."));
            return;
          }
          resolve({ blob, dataUrl });
        },
        "image/jpeg",
        0.72
      );
    });
  }

  async analyzeFrame(ch, forceImmediate) {
    if (!ch.isActive || ch.inFlight) {
      return;
    }
    const video = ch.video;
    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      this._rescheduleLoop(ch);
      return;
    }

    const cambio = forceImmediate ? true : this._huboCambioSignificativo(ch);
    let recheckPorAlertaActiva = false;
    if (!cambio) {
      ch.staticSkipCount += 1;
      if (ch.currentAlertId && ch.staticSkipCount >= 3) {
        recheckPorAlertaActiva = true;
        ch.staticSkipCount = 0;
      } else {
        if (!ch.currentAlertId) {
          this._updateChannelStatus(ch, "idle", "VIGILANDO (sin cambios)");
        }
        ch.quotaHint = "Escena sin cambios — ahorrando cuota";
        if (ch.id === this.focusedId) {
          this.els.quotaHint.textContent = ch.quotaHint;
        }
        this._rescheduleLoop(ch);
        return;
      }
    } else {
      ch.staticSkipCount = 0;
    }

    if (ch.timerId !== null) {
      window.clearTimeout(ch.timerId);
      ch.timerId = null;
    }

    ch.inFlight = true;
    this._updateChannelStatus(ch, "scanning", "REVISANDO ESCENA...", "Revisando...");
    ch.quotaHint = forceImmediate
      ? "Analizando instante solicitado..."
      : recheckPorAlertaActiva
      ? "Verificando si la alerta activa ya se corrigió..."
      : "Cambio detectado en escena · revisando...";
    if (ch.id === this.focusedId) {
      this.els.btnNow.disabled = true;
      this.els.quotaHint.textContent = ch.quotaHint;
    }

    const controller = new AbortController();
    ch.activeController = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 45000);

    try {
      const { blob, dataUrl } = await this._capturarFrameJpeg(ch);
      const perfil = this.getPerfil();
      const reporte = await analizarVisual({
        imagenBlob: blob,
        filename: `${ch.id}-frame.jpg`,
        rubro_ui: perfil.rubro_ui,
        region: perfil.region,
        tipo_empresa: perfil.tipo_empresa,
        tramo_trabajadores: perfil.tramo_trabajadores,
        rol_usuario: perfil.rol_usuario || "dueno_mype",
        origen: "vigia",
        camara_id: ch.nombre,
        signal: controller.signal,
      });

      if (!ch.isActive) {
        return;
      }
      ch.lastReporte = reporte;
      ch.lastSnapshotUrl = dataUrl;
      this._procesarResultadoCanal(ch, reporte);
    } catch (err) {
      if (ch.isActive) {
        if (err?.status === 429) {
          this.els.autoScanToggle.checked = false;
          this.channels.forEach((c) => {
            if (c.timerId !== null) {
              window.clearTimeout(c.timerId);
              c.timerId = null;
            }
          });
          ch.quotaHint = err.message;
          this._updateChannelStatus(ch, "blocked", "CUOTA DIARIA ALCANZADA · CAMBIA DE CLAVE", "Cuota 429");
        } else if (err?.status === 503) {
          ch.quotaHint = err.message;
          this._updateChannelStatus(ch, "blocked", "SERVIDOR OCUPADO · REINTENTA EN UNOS SEGUNDOS", "Ocupado");
        } else {
          ch.quotaHint =
            err?.message || "El análisis se demoró o perdió conexión. Pulsa 'Analizar instante ahora'.";
          this._updateChannelStatus(ch, "blocked", "ANÁLISIS DEMORADO / REINTENTAR", "Reintentar");
        }
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (ch.activeController === controller) {
        ch.activeController = null;
      }
      ch.inFlight = false;
      if (ch.id === this.focusedId) {
        this._syncFocusedUI();
      } else {
        this.onStateChange?.();
      }
      if (ch.isActive) {
        this._rescheduleLoop(ch);
      }
    }
  }

  _procesarResultadoCanal(ch, reporte) {
    const hora = new Date().toLocaleTimeString("es-PE", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });

    if (reporte.calidad_imagen === "INSUFICIENTE") {
      ch.currentHallazgos = [];
      ch.currentAlertId = null;
      ch.insuficienteMsg = reporte.mensaje_calidad;
      ch.quotaHint = `Último análisis ${hora} · imagen insuficiente`;
      this._drawOverlay(ch);
      this._updateChannelStatus(ch, "blocked", "CÁMARA OBSTRUIDA / SIN LUZ O RED", "Obstruida");
      return;
    }

    ch.insuficienteMsg = "";
    ch.currentHallazgos = reporte.hallazgos || [];
    this._drawOverlay(ch);
    const nHallazgos = ch.currentHallazgos.length;
    ch.quotaHint = `Último análisis ${hora} · ${nHallazgos} ${
      nHallazgos === 1 ? "hallazgo" : "hallazgos"
    }`;

    const prevTitles = ch.prevHallazgoTitles || [];
    const currentTitles = ch.currentHallazgos.map((h) => h.titulo);
    const prevSet = new Set(prevTitles.map((t) => t.toLowerCase()));
    const currSet = new Set(currentTitles.map((t) => t.toLowerCase()));

    const nuevos = ch.currentHallazgos.filter((h) => !prevSet.has(h.titulo.toLowerCase()));
    const resueltos = prevTitles.filter((t) => !currSet.has(t.toLowerCase()));
    const persistentes = ch.currentHallazgos.filter((h) => prevSet.has(h.titulo.toLowerCase()));

    let narrativa = "";
    if (nuevos.length > 0) {
      narrativa = `Agente en ${ch.nombre}: detecté ${nuevos.length} riesgo(s) nuevo(s) — prioridad inmediata: ${nuevos[0].titulo}.`;
    } else if (resueltos.length > 0) {
      narrativa = `Agente en ${ch.nombre}: ¡bien! Ya se resolvió '${resueltos[0]}'. Sigo vigilando el área.`;
    } else if (persistentes.length > 0) {
      narrativa = `Agente en ${ch.nombre}: el riesgo '${persistentes[0].titulo}' continúa activo; alerta vigente en supervisor.`;
    } else {
      narrativa = `Agente en ${ch.nombre}: área despejada en esta toma. Sigo vigilando el espacio.`;
    }

    ch.prevHallazgoTitles = currentTitles;
    ch.agentNarrative = narrativa;
    ch.lastTrace = `Traza ${hora}: Visión box_2d → MTPE → RAG Ley 29783 → SUNAFIL 2026`;
    this._appendLog(ch.nombre, "AGENTE", narrativa);

    const leves = ch.currentHallazgos.filter((h) => h.gravedad_sunafil === "LEVE");
    leves.forEach((h) => this._appendLog(ch.nombre, "LEVE", `${h.titulo}: ${h.accion_correctiva}`));

    const critico = ch.currentHallazgos.find(
      (h) => h.gravedad_sunafil === "MUY_GRAVE" || h.gravedad_sunafil === "GRAVE"
    );

    if (!critico) {
      ch.currentAlertId = null;
      this._updateChannelStatus(ch, "idle", "VIGILANDO (sin cambios)", "Despejada");
      return;
    }

    ch.currentAlertId = reporte.id_alerta || null;
    this._updateChannelStatus(ch, "alert", "ALERTA ACTIVA", "ALERTA");
    this._dispararSonidoEscalonado(ch, critico);
    this._appendLog(ch.nombre, critico.gravedad_sunafil, `${critico.titulo} — ${critico.accion_correctiva}`);
  }

  _renderLiveHallazgos(ch) {
    if (!this.els.liveCount || !this.els.liveList) {
      return;
    }
    const hallazgos = ch?.currentHallazgos || [];
    this.els.liveCount.textContent = String(hallazgos.length);
    if (!ch?.isActive && !ch?.lastReporte) {
      this.els.liveList.innerHTML =
        `<p class="muted-text">Inicia la cámara o un video para ver todos los hallazgos en vivo.</p>`;
      return;
    }
    if (hallazgos.length === 0) {
      this.els.liveList.innerHTML =
        `<p class="muted-text">Área despejada en esta toma · Vigilando...</p>`;
      return;
    }
    this.els.liveList.innerHTML = hallazgos
      .map((h) => {
        const pal = COLORES_VIGIA[h.gravedad_sunafil] || COLORES_VIGIA.LEVE;
        return `
          <article class="vigia-live-item sev-${this._esc(h.gravedad_sunafil)}">
            <div class="badges-row">
              <span class="badge badge-sev-${this._esc(h.gravedad_sunafil)}">${pal.label}</span>
              <span class="badge badge-cost">${this._esc(h.id_hallazgo)}</span>
            </div>
            <h4>${this._esc(h.titulo)}</h4>
            <p><strong>Acción inmediata:</strong> ${this._esc(h.accion_correctiva)}</p>
          </article>
        `;
      })
      .join("");
  }

  _mostrarBannerCritico(h) {
    const isMuyGrave = h.gravedad_sunafil === "MUY_GRAVE";
    this.els.alertBadges.innerHTML = `
      <span class="badge badge-sev-${h.gravedad_sunafil}">
        ${isMuyGrave ? "▲ MUY GRAVE" : "● GRAVE"}
      </span>
      <span class="badge badge-cost">${h.id_hallazgo}</span>
    `;
    this.els.alertTitle.textContent = h.titulo;
    this.els.alertDesc.textContent = h.descripcion_simple;
    this.els.alertAction.textContent = h.accion_correctiva;
    this.els.alertBanner.classList.remove("is-hidden");
  }

  _dispararSonidoEscalonado(ch, h) {
    const now = Date.now();
    if (this.mutedUntil > now) {
      return;
    }
    const catKey = `${ch.id}:${h.categoria_sst || "General"}`;
    const lastPlayed = this.cooldownByCategory.get(catKey) || 0;
    if (now - lastPlayed < COOLDOWN_MS) {
      return;
    }
    this.cooldownByCategory.set(catKey, now);

    if (h.gravedad_sunafil === "MUY_GRAVE" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(`${ch.nombre}. ${h.titulo}. ${h.accion_correctiva}`);
        utter.lang = "es-PE";
        utter.rate = 1.0;
        window.speechSynthesis.speak(utter);
      } catch {
        this._beepWebAudio(880, 0.25);
      }
    } else if (h.gravedad_sunafil === "GRAVE") {
      this._beepWebAudio(660, 0.2);
    }
  }

  _beepWebAudio(freq, duration) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      return;
    }
    try {
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.14, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch {
      // Silencio si el navegador bloqueó audio automático
    }
  }

  _appendLog(camName, nivel, texto) {
    const hora = new Date().toLocaleTimeString("es-PE", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    this.logEntries.unshift({ hora, camName, nivel, texto });
    this.logEntries = this.logEntries.slice(0, 20);
    this.els.logList.innerHTML = this.logEntries
      .map(
        (item) => `
        <li class="vigia-log-item">
          <span class="log-time">${item.hora}</span>
          <strong>[${this._esc(item.camName)} · ${this._esc(item.nivel)}]</strong>
          <span>${this._esc(item.texto)}</span>
        </li>
      `
      )
      .join("");
  }

  _drawOverlay(ch) {
    const video = ch.video;
    const canvas = ch.overlay;
    if (!canvas || !video) {
      return;
    }
    const w = video.clientWidth || 640;
    const h = video.clientHeight || 360;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    for (const item of ch.currentHallazgos) {
      if (!Array.isArray(item.box_2d) || item.box_2d.length !== 4) {
        continue;
      }
      const [ymin, xmin, ymax, xmax] = item.box_2d;
      const x = (xmin / 1000) * w;
      const y = (ymin / 1000) * h;
      const bw = ((xmax - xmin) / 1000) * w;
      const bh = ((ymax - ymin) / 1000) * h;
      if (bw <= 2 || bh <= 2) {
        continue;
      }
      const pal = COLORES_VIGIA[item.gravedad_sunafil] || COLORES_VIGIA.LEVE;
      ctx.fillStyle = pal.fill;
      ctx.fillRect(x, y, bw, bh);
      ctx.lineWidth = 3;
      ctx.strokeStyle = pal.stroke;
      ctx.strokeRect(x, y, bw, bh);

      const tag = `${item.id_hallazgo} ${pal.label}`;
      ctx.font = "bold 13px system-ui, sans-serif";
      const tw = ctx.measureText(tag).width + 12;
      const by = y >= 24 ? y - 22 : y + 2;
      ctx.fillStyle = pal.badge;
      ctx.fillRect(x, by, tw, 22);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(tag, x + 6, by + 15);
    }
  }

  _esc(val) {
    return String(val ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }
}
