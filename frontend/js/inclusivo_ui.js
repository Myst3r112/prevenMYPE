/**
 * Controlador de la 3.ª pestaña sin cámara (inclusión total y riesgos no visuales):
 * - Sub-modo A: Solo Voz Guiada (MediaRecorder máx 35s o subida de audio)
 * - Sub-modo B: Entrevista rápida MTPE (5 preguntas con botones grandes de 1 toque)
 */

import {
  analizarVoz,
  evaluarEntrevista,
  obtenerPreguntasEntrevista,
} from "/static/js/api_client.js";

const MAX_REC_SECONDS = 35;

export class InclusivoController {
  constructor(
    els,
    getPerfil,
    getPreguntasRubro,
    onReporteListo,
    onError,
    onStateChange,
    getHallazgosCamara = () => []
  ) {
    this.els = els;
    this.getPerfil = getPerfil;
    this.getPreguntasRubro = getPreguntasRubro;
    this.onReporteListo = onReporteListo;
    this.onError = onError;
    this.onStateChange = onStateChange;
    this.getHallazgosCamara = getHallazgosCamara;

    this.subMode = "voz"; // "voz" | "entrevista"
    this.isBusy = false;

    this.mediaRecorder = null;
    this.mediaStream = null;
    this.audioChunks = [];
    this.recordTimer = null;
    this.recordSeconds = 0;

    this.audioBlob = null;
    this.audioFilename = "nota-voz.webm";
    this.audioUrl = null;

    this.preguntasEntrevista = [];
    this.respuestasMap = new Map();
    this.loadedCacheKey = "";

    this._bindEvents();
  }

  _bindEvents() {
    this.els.btnSubVoz.addEventListener("click", () => this.switchSubMode("voz"));
    this.els.btnSubEntrevista.addEventListener("click", () => this.switchSubMode("entrevista"));
    this.els.btnIrEntrevista.addEventListener("click", () => this.switchSubMode("entrevista"));

    this.els.btnRecord.addEventListener("click", () => this.startRecording());
    this.els.btnStop.addEventListener("click", () => this.stopRecording());
    this.els.fileInput.addEventListener("change", (e) => this._handleAudioFile(e));
    this.els.btnAnalizarAudio.addEventListener("click", () => this.submitAudio());

    this.els.entrevistaList.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-ent-id][data-ent-val]");
      if (!btn || this.isBusy) {
        return;
      }
      const id = btn.dataset.entId;
      const val = btn.dataset.entVal;
      this.respuestasMap.set(id, val);
      this._renderEntrevistaPreguntas();
      this._notifyState();
    });

    this.els.btnEvaluarEntrevista.addEventListener("click", () => this.submitEntrevista());
    this.els.btnRefrescarEntrevista?.addEventListener("click", () =>
      this.cargarPreguntasEntrevista(true)
    );
  }

  _notifyState() {
    this.els.btnAnalizarAudio.disabled = this.isBusy || !this.audioBlob;
    const allAnswered =
      this.preguntasEntrevista.length > 0 &&
      this.preguntasEntrevista.every((p) => this.respuestasMap.has(p.id_pregunta));
    this.els.btnEvaluarEntrevista.disabled = this.isBusy || !allAnswered;
    this.onStateChange?.();
  }

  canSubmitActive() {
    if (this.isBusy) {
      return false;
    }
    if (this.subMode === "voz") {
      return Boolean(this.audioBlob);
    }
    return (
      this.preguntasEntrevista.length > 0 &&
      this.preguntasEntrevista.every((p) => this.respuestasMap.has(p.id_pregunta))
    );
  }

  getPrimaryButtonLabel() {
    if (this.isBusy) {
      return "Procesando revisión...";
    }
    return this.subMode === "voz"
      ? "Analizar mi audio ahora"
      : "Generar mi Plan de Prevención";
  }

  submitActive() {
    if (this.subMode === "voz") {
      this.submitAudio();
    } else {
      this.submitEntrevista();
    }
  }

  syncPerfil() {
    const preguntas = this.getPreguntasRubro() || [];
    this.els.vozGuiaList.innerHTML = preguntas
      .map((p) => `<li>${this._esc(p)}</li>`)
      .join("");

    if (this.subMode === "entrevista") {
      this.cargarPreguntasEntrevista();
    }
  }

  switchSubMode(mode) {
    this.subMode = mode;
    const isVoz = mode === "voz";
    this.els.btnSubVoz.classList.toggle("is-active", isVoz);
    this.els.btnSubVoz.setAttribute("aria-selected", isVoz ? "true" : "false");
    this.els.btnSubEntrevista.classList.toggle("is-active", !isVoz);
    this.els.btnSubEntrevista.setAttribute("aria-selected", !isVoz ? "true" : "false");

    this.els.subVozPanel.classList.toggle("is-hidden", !isVoz);
    this.els.subEntrevistaPanel.classList.toggle("is-hidden", isVoz);

    if (!isVoz) {
      this.cargarPreguntasEntrevista();
    }
    this._notifyState();
  }

  _formatTimer(sec) {
    const s = String(sec).padStart(2, "0");
    return `00:${s} / 00:${MAX_REC_SECONDS}`;
  }

  async startRecording() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      this.onError("Tu navegador no permite grabar audio aquí. Usa 'Subir audio' o 'Entrevista rápida'.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.mediaStream = stream;
      this.audioChunks = [];
      const preferredMime = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : MediaRecorder.isTypeSupported("audio/ogg")
        ? "audio/ogg"
        : "";
      this.mediaRecorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          this.audioChunks.push(e.data);
        }
      };

      this.mediaRecorder.onstop = () => {
        const mime = this.mediaRecorder?.mimeType || "audio/webm";
        const blob = new Blob(this.audioChunks, { type: mime });
        this._setAudioBlob(blob, mime.includes("ogg") ? "nota-voz.ogg" : "nota-voz.webm");
        this._cleanupStream();
      };

      this.mediaRecorder.start();
      this.recordSeconds = 0;
      this.els.timer.textContent = this._formatTimer(0);
      this.els.btnRecord.classList.add("is-hidden");
      this.els.btnStop.classList.remove("is-hidden");

      this.recordTimer = window.setInterval(() => {
        this.recordSeconds += 1;
        this.els.timer.textContent = this._formatTimer(this.recordSeconds);
        if (this.recordSeconds >= MAX_REC_SECONDS) {
          this.stopRecording();
        }
      }, 1000);
    } catch {
      this._cleanupStream();
      this.onError("No pudimos usar el micrófono. Puedes subir un audio o responder las 5 preguntas rápidas.");
    }
  }

  stopRecording() {
    if (this.recordTimer !== null) {
      window.clearInterval(this.recordTimer);
      this.recordTimer = null;
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      this.mediaRecorder.stop();
    } else {
      this._cleanupStream();
    }
    this.els.btnRecord.classList.remove("is-hidden");
    this.els.btnStop.classList.add("is-hidden");
  }

  _cleanupStream() {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
  }

  _setAudioBlob(blob, filename) {
    if (this.audioUrl) {
      URL.revokeObjectURL(this.audioUrl);
    }
    this.audioBlob = blob;
    this.audioFilename = filename;
    this.audioUrl = URL.createObjectURL(blob);
    this.els.audioPlayer.src = this.audioUrl;
    this.els.audioPlayer.classList.remove("is-hidden");
    const kb = Math.max(1, Math.round(blob.size / 1024));
    this.els.fileMeta.textContent = `Audio listo (${kb} KB) · se revisa al instante y se borra al terminar.`;
    this._notifyState();
  }

  _handleAudioFile(event) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    this._setAudioBlob(file, file.name || "audio.mp3");
  }

  async submitAudio() {
    if (!this.audioBlob || this.isBusy) {
      return;
    }
    this.isBusy = true;
    this.els.loadingBox.classList.remove("is-hidden");
    this._notifyState();

    try {
      const perfil = this.getPerfil();
      const reporte = await analizarVoz({
        audioBlob: this.audioBlob,
        audioFilename: this.audioFilename,
        imagenBlob: null,
        imagenFilename: null,
        rubro_ui: perfil.rubro_ui,
        region: perfil.region,
        tipo_empresa: perfil.tipo_empresa,
        tramo_trabajadores: perfil.tramo_trabajadores,
        rol_usuario: perfil.rol_usuario || "dueno_mype",
      });
      await this.onReporteListo(reporte, null);
    } catch (err) {
      this.onError(
        err.message || "No se pudo analizar el audio.",
        err.retryable ? () => this.submitAudio() : null
      );
    } finally {
      this.isBusy = false;
      this.els.loadingBox.classList.add("is-hidden");
      this._notifyState();
    }
  }

  async cargarPreguntasEntrevista(forceRefresh = false) {
    const perfil = this.getPerfil();
    const hallazgosCamara = this.getHallazgosCamara?.() || [];
    const cacheKey = `${perfil.rubro_ui}::${perfil.region}::${hallazgosCamara.join("|")}`;
    if (!forceRefresh && cacheKey === this.loadedCacheKey && this.preguntasEntrevista.length > 0) {
      return;
    }
    if (this.els.btnRefrescarEntrevista) {
      this.els.btnRefrescarEntrevista.disabled = true;
      this.els.btnRefrescarEntrevista.textContent = "Generando...";
    }
    this.els.entrevistaList.innerHTML = `<p class="muted-text">Generando 5 preguntas conductuales para tu rubro...</p>`;
    try {
      const preguntas = await obtenerPreguntasEntrevista(
        perfil.rubro_ui,
        perfil.region,
        hallazgosCamara,
        true
      );
      this.preguntasEntrevista = preguntas;
      this.respuestasMap.clear();
      this.loadedCacheKey = cacheKey;
      this._renderEntrevistaPreguntas();
      this._notifyState();
    } catch (err) {
      this.onError(err.message || "No se pudieron cargar las preguntas.");
    } finally {
      if (this.els.btnRefrescarEntrevista) {
        this.els.btnRefrescarEntrevista.disabled = false;
        this.els.btnRefrescarEntrevista.textContent = "Generar otras preguntas";
      }
    }
  }

  _renderEntrevistaPreguntas() {
    const opciones = [
      { val: "SI", label: "Sí" },
      { val: "A_VECES", label: "A veces" },
      { val: "NO", label: "No" },
      { val: "NO_APLICA", label: "No aplica" },
    ];
    this.els.entrevistaList.innerHTML = this.preguntasEntrevista
      .map((p, idx) => {
        const current = this.respuestasMap.get(p.id_pregunta) || "";
        const btns = opciones
          .map(
            (op) => `
            <button type="button"
              class="btn btn-outline btn-sm entrevista-btn ${current === op.val ? "is-selected" : ""}"
              data-ent-id="${this._esc(p.id_pregunta)}"
              data-ent-val="${op.val}">
              ${op.label}
            </button>
          `
          )
          .join("");
        return `
          <article class="card entrevista-card">
            <p class="entrevista-causa">${this._esc(p.causa_mtpe_relacionada)}</p>
            <h4 class="entrevista-q">${idx + 1}. ${this._esc(p.texto)}</h4>
            <div class="entrevista-options-grid">${btns}</div>
          </article>
        `;
      })
      .join("");
  }

  async submitEntrevista() {
    if (!this.canSubmitActive()) {
      return;
    }
    this.isBusy = true;
    this.els.loadingBox.classList.remove("is-hidden");
    this._notifyState();

    try {
      const perfil = this.getPerfil();
      const respuestas = this.preguntasEntrevista.map((p) => ({
        id_pregunta: p.id_pregunta,
        pregunta: p.texto,
        respuesta: this.respuestasMap.get(p.id_pregunta),
      }));
      const reporte = await evaluarEntrevista({ perfil, respuestas });
      await this.onReporteListo(reporte, null);
    } catch (err) {
      this.onError(
        err.message || "No se pudo evaluar la entrevista.",
        err.retryable ? () => this.submitEntrevista() : null
      );
    } finally {
      this.isBusy = false;
      this.els.loadingBox.classList.add("is-hidden");
      this._notifyState();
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
