/**
 * Controlador del Modo Vigía Continuo (Corte 3A):
 * - Doble fuente: cámara en vivo (getUserMedia) o video de prueba (.mp4/.webm) en bucle
 * - Compuerta de cambio 64x64 px para ahorrar cuota (omitida en análisis manual)
 * - Candado in-flight + cooldown de 60s por categoría SST + silencio 10 min
 * - Overlay <canvas> en tiempo real + voz/tono Web Audio según gravedad
 * - Sincronización bidireccional con /api/alertas (RAM)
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

const COOLDOWN_MS = 60 * 1000;
const MUTE_MS = 10 * 60 * 1000;

export class VigiaController {
  constructor(els, getPerfil, onVerPlanCompleto, onError) {
    this.els = els;
    this.getPerfil = getPerfil;
    this.onVerPlanCompleto = onVerPlanCompleto;
    this.onError = onError;

    this.stream = null;
    this.videoObjectUrl = null;
    this.isActive = false;
    this.inFlight = false;
    this.activeController = null;
    this.timerId = null;
    this.syncId = null;
    this.lastLumaVector = null;
    this.staticSkipCount = 0;
    this.selectedDeviceId = "";
    this.cooldownByCategory = new Map();
    this.mutedUntil = 0;

    this.lastReporte = null;
    this.lastSnapshotUrl = null;
    this.currentAlertId = null;
    this.currentHallazgos = [];
    this.logEntries = [];

    this.gateCanvas = document.createElement("canvas");
    this.gateCanvas.width = 64;
    this.gateCanvas.height = 64;
    this.gateCtx = this.gateCanvas.getContext("2d", { willReadFrequently: true });

    this.captureCanvas = document.createElement("canvas");
    this.captureCtx = this.captureCanvas.getContext("2d");

    this._bindEvents();
    this._syncSupervisorUrl();
    this._enumerateCameras();
  }

  _syncSupervisorUrl() {
    const fullUrl = `${window.location.origin}/supervisor`;
    this.els.supervisorLink.href = "/supervisor";
    this.els.supervisorLink.textContent = fullUrl;
  }

  async _enumerateCameras() {
    if (!navigator.mediaDevices?.enumerateDevices || !this.els.deviceSelect) {
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === "videoinput");
      const current = this.selectedDeviceId;
      const options = ['<option value="">Cámara predeterminada</option>'];
      videoInputs.forEach((dev, idx) => {
        const label = dev.label || `Cámara ${idx + 1}`;
        const sel = dev.deviceId === current ? "selected" : "";
        options.push(`<option value="${this._esc(dev.deviceId)}" ${sel}>${this._esc(label)}</option>`);
      });
      this.els.deviceSelect.innerHTML = options.join("");
    } catch {
      // Ignorar si el navegador restringe enumerar dispositivos antes de permiso
    }
  }

  _bindEvents() {
    this.els.btnCamera.addEventListener("click", () => this.startCamera());
    this.els.videoInput.addEventListener("change", (e) => this.startTestVideo(e));
    this.els.btnStop.addEventListener("click", () => this.stop());
    this.els.btnNow.addEventListener("click", () => this.analyzeFrame(true));
    this.els.autoScanToggle.addEventListener("change", () => this._onAutoScanToggle());
    this.els.intervalSelect.addEventListener("change", () => this._rescheduleLoop());
    this.els.btnMute.addEventListener("click", () => this._toggleMute());
    if (this.els.deviceSelect) {
      this.els.deviceSelect.addEventListener("change", () => {
        this.selectedDeviceId = this.els.deviceSelect.value;
        if (this.stream && this.isActive) {
          this.startCamera();
        }
      });
    }

    this.els.btnAtendida.addEventListener("click", () => this._marcarAlerta("ATENDIDA"));
    this.els.btnFalsa.addEventListener("click", () => this._marcarAlerta("FALSA_ALARMA"));
    this.els.btnVerPlan.addEventListener("click", () => {
      if (this.lastReporte) {
        this.onVerPlanCompleto(this.lastReporte, this.lastSnapshotUrl);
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

    this.els.video.addEventListener("loadedmetadata", () => this._drawOverlay());
    window.addEventListener("resize", () => this._drawOverlay());
  }

  _setStatus(mode, text) {
    const bar = this.els.statusBar;
    bar.classList.remove("status-idle", "status-scanning", "status-alert", "status-blocked");
    bar.classList.add(`status-${mode}`);
    this.els.statusText.textContent = text;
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

  async startCamera() {
    this.stop();
    if (!navigator.mediaDevices?.getUserMedia) {
      this.onError("Tu navegador no permite abrir la cámara aquí. Usa 'Cargar video de prueba (.mp4/.webm)'.");
      return;
    }
    try {
      const videoConstraint = this.selectedDeviceId
        ? { deviceId: { exact: this.selectedDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } };
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraint,
        audio: false,
      });
      this.stream = stream;
      this.els.video.srcObject = stream;
      this.els.video.loop = false;
      await this.els.video.play();
      await this._enumerateCameras();
      this._onSourceReady();
    } catch {
      this._setStatus("blocked", "CÁMARA OBSTRUIDA / SIN LUZ O RED");
      this.onError("No pudimos acceder a la cámara. Revisa el permiso o usa un video de prueba.");
    }
  }

  async startTestVideo(event) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    this.stop();
    try {
      const video = this.els.video;
      this.videoObjectUrl = URL.createObjectURL(file);
      video.srcObject = null;
      video.src = this.videoObjectUrl;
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

      this._onSourceReady();
    } catch {
      this.onError("No se pudo reproducir el video seleccionado. Prueba con MP4 o WebM.");
    }
  }

  _onSourceReady() {
    this.isActive = true;
    this.lastLumaVector = null;
    this.staticSkipCount = 0;
    this.els.emptyStage.classList.add("is-hidden");
    this.els.btnStop.classList.remove("is-hidden");
    this.els.btnNow.disabled = false;
    this._setStatus("idle", "VIGILANDO (sin cambios)");
    this._startSyncPolling();
    // Disparar primer análisis tras 500 ms sin congelar ni pausar el video en vivo
    window.setTimeout(() => {
      if (this.isActive) {
        this.analyzeFrame(true);
      }
    }, 500);
  }

  _onAutoScanToggle() {
    if (!this.isActive) {
      return;
    }
    if (this.els.autoScanToggle.checked) {
      this.els.quotaHint.textContent = "Escaneo automático activado.";
      this._rescheduleLoop();
    } else {
      if (this.timerId !== null) {
        window.clearTimeout(this.timerId);
        this.timerId = null;
      }
      this.els.quotaHint.textContent = "Escaneo automático apagado (modo manual).";
    }
  }

  stop() {
    this.isActive = false;
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = null;
    }
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.syncId !== null) {
      window.clearInterval(this.syncId);
      this.syncId = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.videoObjectUrl) {
      URL.revokeObjectURL(this.videoObjectUrl);
      this.videoObjectUrl = null;
    }
    this.els.video.pause();
    this.els.video.srcObject = null;
    this.els.video.removeAttribute("src");
    this.els.emptyStage.classList.remove("is-hidden");
    this.els.btnStop.classList.add("is-hidden");
    this.els.btnNow.disabled = true;
    this.currentHallazgos = [];
    this._drawOverlay();
    this._setStatus("idle", "VIGILANDO (sin cambios)");
  }

  _rescheduleLoop() {
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (!this.isActive || this.inFlight || !this.els.autoScanToggle.checked) {
      return;
    }
    const seconds = Number(this.els.intervalSelect.value || 6);
    this.timerId = window.setTimeout(() => {
      if (this.isActive && this.els.autoScanToggle.checked) {
        this.analyzeFrame(false);
      }
    }, seconds * 1000);
  }

  _startSyncPolling() {
    if (this.syncId !== null) {
      window.clearInterval(this.syncId);
    }
    this.syncId = window.setInterval(() => this._syncAlertState(), 4000);
  }

  async _syncAlertState() {
    if (!this.currentAlertId) {
      return;
    }
    try {
      const alertas = await obtenerAlertas();
      const match = alertas.find((a) => a.id_alerta === this.currentAlertId);
      if (match && match.estado !== "ACTIVA") {
        this._resolverBannerLocal(
          match.estado === "ATENDIDA" ? "Marcada como atendida desde supervisor" : "Marcada como falsa alarma"
        );
      }
    } catch {
      // Ignorar fallos silenciosos de sincronización en segundo plano
    }
  }

  _resolverBannerLocal(nota) {
    this.currentAlertId = null;
    this.currentHallazgos = [];
    this._drawOverlay();
    this.els.alertBanner.classList.add("is-hidden");
    this._setStatus("idle", "VIGILANDO (sin cambios)");
    this._appendLog("INFO", nota);
  }

  async _marcarAlerta(estado) {
    const id = this.currentAlertId;
    if (!id) {
      this._resolverBannerLocal("Alerta cerrada");
      return;
    }
    try {
      await actualizarEstadoAlerta(id, estado);
      this._resolverBannerLocal(estado === "ATENDIDA" ? "Alerta atendida" : "Descartada como falsa alarma");
    } catch (err) {
      this.onError(err.message || "No se pudo actualizar la alerta.");
    }
  }

  _huboCambioSignificativo() {
    const video = this.els.video;
    if (!video.videoWidth || !video.videoHeight || !this.gateCtx) {
      return false;
    }
    this.gateCtx.drawImage(video, 0, 0, 64, 64);
    const data = this.gateCtx.getImageData(0, 0, 64, 64).data;
    const totalPixels = 64 * 64;
    const luma = new Float32Array(totalPixels);
    for (let i = 0; i < totalPixels; i += 1) {
      const p = i * 4;
      luma[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }
    if (!this.lastLumaVector) {
      this.lastLumaVector = luma;
      return true;
    }
    let diffSum = 0;
    let changedPixels = 0;
    for (let i = 0; i < totalPixels; i += 1) {
      const d = Math.abs(luma[i] - this.lastLumaVector[i]);
      diffSum += d;
      if (d > 18) {
        changedPixels += 1;
      }
    }
    const meanDiff = diffSum / totalPixels;
    const pctChanged = changedPixels / totalPixels;
    const changed = meanDiff >= 5.5 || pctChanged >= 0.06;
    if (changed) {
      this.lastLumaVector = luma;
    }
    return changed;
  }

  _capturarFrameJpeg() {
    const video = this.els.video;
    const escala = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.max(1, Math.round(video.videoWidth * escala));
    const h = Math.max(1, Math.round(video.videoHeight * escala));
    this.captureCanvas.width = w;
    this.captureCanvas.height = h;
    this.captureCtx.drawImage(video, 0, 0, w, h);
    const dataUrl = this.captureCanvas.toDataURL("image/jpeg", 0.78);

    return new Promise((resolve, reject) => {
      this.captureCanvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error("No se pudo capturar el fotograma actual."));
            return;
          }
          resolve({ blob, dataUrl });
        },
        "image/jpeg",
        0.78
      );
    });
  }

  async analyzeFrame(forceImmediate) {
    if (!this.isActive || this.inFlight) {
      return;
    }
    const video = this.els.video;
    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      this._rescheduleLoop();
      return;
    }

    const cambio = forceImmediate ? true : this._huboCambioSignificativo();
    let recheckPorAlertaActiva = false;
    if (!cambio) {
      this.staticSkipCount += 1;
      if (this.currentAlertId && this.staticSkipCount >= 3) {
        recheckPorAlertaActiva = true;
        this.staticSkipCount = 0;
      } else {
        if (!this.currentAlertId) {
          this._setStatus("idle", "VIGILANDO (sin cambios)");
        }
        this.els.quotaHint.textContent = "Escena sin cambios — ahorrando cuota";
        this._rescheduleLoop();
        return;
      }
    } else {
      this.staticSkipCount = 0;
    }

    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }

    this.inFlight = true;
    this.els.btnNow.disabled = true;
    this._setStatus("scanning", "REVISANDO ESCENA...");
    this.els.quotaHint.textContent = forceImmediate
      ? "Analizando instante solicitado..."
      : recheckPorAlertaActiva
      ? "Verificando si la alerta activa ya se corrigió..."
      : "Cambio detectado en escena · revisando...";

    const controller = new AbortController();
    this.activeController = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 45000);

    try {
      const { blob, dataUrl } = await this._capturarFrameJpeg();
      const perfil = this.getPerfil();
      const camaraId = this.els.cameraNameInput?.value.trim() || "CAM 01";
      const reporte = await analizarVisual({
        imagenBlob: blob,
        filename: "vigia-frame.jpg",
        rubro_ui: perfil.rubro_ui,
        region: perfil.region,
        tipo_empresa: perfil.tipo_empresa,
        tramo_trabajadores: perfil.tramo_trabajadores,
        origen: "vigia",
        camara_id: camaraId,
        signal: controller.signal,
      });

      if (!this.isActive) {
        return;
      }
      this.lastReporte = reporte;
      this.lastSnapshotUrl = dataUrl;
      this.els.btnVerPlan.disabled = false;
      this._procesarResultadoVigia(reporte);
    } catch (err) {
      if (this.isActive) {
        if (err?.status === 429) {
          this.els.autoScanToggle.checked = false;
          if (this.timerId !== null) {
            window.clearTimeout(this.timerId);
            this.timerId = null;
          }
          this._setStatus("blocked", "CUOTA DIARIA ALCANZADA · CAMBIA DE CLAVE");
          this.els.quotaHint.textContent = err.message;
        } else if (err?.status === 503) {
          this._setStatus("blocked", "SERVIDOR OCUPADO · REINTENTA EN UNOS SEGUNDOS");
          this.els.quotaHint.textContent = err.message;
        } else {
          this._setStatus("blocked", "ANÁLISIS DEMORADO / REINTENTAR");
          this.els.quotaHint.textContent =
            err?.message || "El análisis se demoró o perdió conexión. Pulsa 'Analizar instante ahora'.";
        }
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (this.activeController === controller) {
        this.activeController = null;
      }
      this.inFlight = false;
      if (this.isActive) {
        this.els.btnNow.disabled = false;
        this._rescheduleLoop();
      }
    }
  }

  _procesarResultadoVigia(reporte) {
    const hora = new Date().toLocaleTimeString("es-PE", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });

    if (reporte.calidad_imagen === "INSUFICIENTE") {
      this.currentHallazgos = [];
      this._drawOverlay();
      this._renderLiveHallazgos([]);
      this.els.alertBanner.classList.add("is-hidden");
      this.els.insuficienteBox.classList.remove("is-hidden");
      this.els.insuficienteMsg.textContent = reporte.mensaje_calidad;
      this._setStatus("blocked", "CÁMARA OBSTRUIDA / SIN LUZ O RED");
      this.els.quotaHint.textContent = `Último análisis ${hora} · imagen insuficiente`;
      return;
    }

    this.els.insuficienteBox.classList.add("is-hidden");
    this.currentHallazgos = reporte.hallazgos || [];
    this._drawOverlay();
    this._renderLiveHallazgos(this.currentHallazgos);
    const nHallazgos = this.currentHallazgos.length;
    this.els.quotaHint.textContent = `Último análisis ${hora} · ${nHallazgos} ${
      nHallazgos === 1 ? "hallazgo" : "hallazgos"
    }`;

    const leves = this.currentHallazgos.filter((h) => h.gravedad_sunafil === "LEVE");
    leves.forEach((h) => this._appendLog("LEVE", `${h.titulo}: ${h.accion_correctiva}`));

    const critico = this.currentHallazgos.find(
      (h) => h.gravedad_sunafil === "MUY_GRAVE" || h.gravedad_sunafil === "GRAVE"
    );

    if (!critico) {
      this.currentAlertId = null;
      this.els.alertBanner.classList.add("is-hidden");
      this._setStatus("idle", "VIGILANDO (sin cambios)");
      return;
    }

    this.currentAlertId = reporte.id_alerta || null;
    this._setStatus("alert", "ALERTA ACTIVA");
    this._mostrarBannerCritico(critico);
    this._dispararSonidoEscalonado(critico);
    this._appendLog(critico.gravedad_sunafil, `${critico.titulo} — ${critico.accion_correctiva}`);
  }

  _renderLiveHallazgos(hallazgos) {
    if (!this.els.liveCount || !this.els.liveList) {
      return;
    }
    this.els.liveCount.textContent = String(hallazgos.length);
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

  _esc(val) {
    return String(val ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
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

  _dispararSonidoEscalonado(h) {
    const now = Date.now();
    if (this.mutedUntil > now) {
      return;
    }
    const cat = h.categoria_sst || "General";
    const lastPlayed = this.cooldownByCategory.get(cat) || 0;
    if (now - lastPlayed < COOLDOWN_MS) {
      return;
    }
    this.cooldownByCategory.set(cat, now);

    if (h.gravedad_sunafil === "MUY_GRAVE" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(`${h.titulo}. ${h.accion_correctiva}`);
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

  _appendLog(nivel, texto) {
    const hora = new Date().toLocaleTimeString("es-PE", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    this.logEntries.unshift({ hora, nivel, texto });
    this.logEntries = this.logEntries.slice(0, 12);
    this.els.logList.innerHTML = this.logEntries
      .map(
        (item) => `
        <li class="vigia-log-item">
          <span class="log-time">${item.hora}</span>
          <strong>[${item.nivel}]</strong>
          <span>${item.texto}</span>
        </li>
      `
      )
      .join("");
  }

  _drawOverlay() {
    const video = this.els.video;
    const canvas = this.els.overlay;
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

    for (const item of this.currentHallazgos) {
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
}
