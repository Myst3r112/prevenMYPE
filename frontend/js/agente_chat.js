/**
 * Copiloto "Tu Agente Prevencionista SST" (drawer accesible con Function Calling,
 * briefing preventivo por rubro/región, dictado por voz SpeechRecognition y contexto en vivo).
 */

import { consultarAgente } from "/static/js/api_client.js";

const TOOL_LABELS = {
  herramienta_consultar_mtpe: "MTPE",
  herramienta_buscar_ley_sst: "RAG Ley 29783",
  herramienta_calcular_multa_sunafil: "SUNAFIL 2026",
  herramienta_obligaciones_mype: "Obligaciones MYPE",
};

const QUICK_CHIPS = [
  "¿Qué debo corregir hoy sin gastar dinero?",
  "¿Me corresponde Comité o Supervisor SST?",
  "¿Cuánto ahorro si subsano a tiempo?",
];

export class AgenteChatController {
  constructor(els, getPerfil, getRubroEtiqueta, getContextoHallazgos) {
    this.els = els;
    this.getPerfil = getPerfil;
    this.getRubroEtiqueta = getRubroEtiqueta;
    this.getContextoHallazgos = getContextoHallazgos;

    this.isOpen = false;
    this.isSending = false;
    this.messages = [];
    this.lastBriefingKey = "";
    this.recognition = null;
    this.isListening = false;

    this._initSpeechRecognition();
    this._renderQuickChips();
    this._bindEvents();
  }

  _initSpeechRecognition() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec || !this.els.btnVoice) {
      if (this.els.btnVoice) {
        this.els.btnVoice.classList.add("is-hidden");
      }
      return;
    }
    const rec = new SpeechRec();
    rec.lang = "es-PE";
    rec.interimResults = false;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim() || "";
      if (transcript && this.els.input) {
        this.els.input.value = this.els.input.value
          ? `${this.els.input.value.trim()} ${transcript}`
          : transcript;
        this.els.input.focus();
      }
    };
    rec.onend = () => {
      this.isListening = false;
      this._syncVoiceButton();
    };
    rec.onerror = () => {
      this.isListening = false;
      this._syncVoiceButton();
    };
    this.recognition = rec;
  }

  _syncVoiceButton() {
    if (!this.els.btnVoice) {
      return;
    }
    this.els.btnVoice.classList.toggle("is-listening", this.isListening);
    this.els.btnVoice.setAttribute("aria-pressed", this.isListening ? "true" : "false");
    this.els.btnVoice.textContent = this.isListening ? "Escuchando..." : "Dictar";
  }

  _renderQuickChips() {
    if (!this.els.quickChips) {
      return;
    }
    this.els.quickChips.innerHTML = QUICK_CHIPS.map(
      (q) => `<button type="button" class="agente-chip" data-agente-q="${this._esc(q)}">${this._esc(q)}</button>`
    ).join("");
  }

  _bindEvents() {
    this.els.fab?.addEventListener("click", () => this.open());
    this.els.btnClose?.addEventListener("click", () => this.close());
    this.els.backdrop?.addEventListener("click", (e) => {
      if (e.target === this.els.backdrop) {
        this.close();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen) {
        this.close();
      }
    });

    this.els.quickChips?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-agente-q]");
      if (btn && !this.isSending) {
        this.sendQuestion(btn.dataset.agenteQ);
      }
    });

    this.els.form?.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = (this.els.input?.value || "").trim();
      if (text && !this.isSending) {
        this.els.input.value = "";
        this.sendQuestion(text);
      }
    });

    this.els.btnVoice?.addEventListener("click", () => {
      if (!this.recognition) {
        return;
      }
      if (this.isListening) {
        this.recognition.stop();
        return;
      }
      try {
        this.isListening = true;
        this._syncVoiceButton();
        this.recognition.start();
      } catch {
        this.isListening = false;
        this._syncVoiceButton();
      }
    });
  }

  setAvailable(visible) {
    if (this.els.fab) {
      this.els.fab.classList.toggle("is-hidden", !visible);
    }
    if (!visible && this.isOpen) {
      this.close();
    }
  }

  ensureBriefing(force = false) {
    const perfil = this.getPerfil();
    const rubroEtiqueta = this.getRubroEtiqueta();
    const key = `${perfil.rubro_ui}|${perfil.region}|${perfil.tipo_empresa}|${perfil.tramo_trabajadores}`;
    if (!force && this.lastBriefingKey === key && this.messages.length > 0) {
      this._syncContextBadge();
      return;
    }
    this.lastBriefingKey = key;

    const esComite = perfil.tramo_trabajadores === "20-50" || perfil.tramo_trabajadores === "51+";
    const organo = esComite
      ? "Comité paritario de SST y Reglamento Interno (RISST)"
      : "Supervisor de SST elegido por los trabajadores";

    const briefing =
      `Hola, soy tu Agente Prevencionista SST para ${rubroEtiqueta} en ${perfil.region}. ` +
      `Por tu tamaño (${perfil.tramo_trabajadores} personas), tu órgano base es ${organo}. ` +
      `Puedo revisar tus alertas en vivo de cámara, consultar datos del MTPE, artículos de la Ley 29783 y calcular tus multas o ahorros SUNAFIL 2026. ¿Por dónde empezamos hoy?`;

    if (this.messages.length === 0) {
      this.messages.push({
        rol: "agente",
        texto: briefing,
        herramientas: ["Briefing inicial"],
        citas: [],
      });
    } else {
      this.messages[0] = {
        rol: "agente",
        texto: briefing,
        herramientas: ["Briefing inicial"],
        citas: [],
      };
    }
    this._syncContextBadge();
    this._renderMessages();
  }

  _syncContextBadge() {
    if (!this.els.contextBadge) {
      return;
    }
    const hallazgos = this.getContextoHallazgos() || [];
    if (hallazgos.length > 0) {
      this.els.contextBadge.textContent = `Viendo ${hallazgos.length} riesgo(s) activos de tu sesión`;
      this.els.contextBadge.classList.remove("is-hidden");
    } else {
      this.els.contextBadge.textContent = "Listo para asesorarte sobre tu local";
      this.els.contextBadge.classList.remove("is-hidden");
    }
  }

  open() {
    this.ensureBriefing();
    this.isOpen = true;
    this.els.backdrop?.classList.remove("is-hidden");
    this.els.drawer?.classList.remove("is-hidden");
    this.els.fab?.setAttribute("aria-expanded", "true");
    this._syncContextBadge();
    this._renderMessages();
    window.setTimeout(() => this.els.input?.focus(), 60);
  }

  close() {
    this.isOpen = false;
    this.els.backdrop?.classList.add("is-hidden");
    this.els.drawer?.classList.add("is-hidden");
    this.els.fab?.setAttribute("aria-expanded", "false");
    if (this.isListening && this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // Ignorar
      }
    }
  }

  async sendQuestion(pregunta) {
    this.ensureBriefing();
    this.messages.push({ rol: "usuario", texto: pregunta, herramientas: [], citas: [] });
    this.isSending = true;
    this._setSendingUI(true);
    this._renderMessages();

    const historial = this.messages
      .slice(1, -1)
      .slice(-8)
      .map((m) => ({ rol: m.rol, texto: m.texto }));

    try {
      const res = await consultarAgente({
        perfil: this.getPerfil(),
        pregunta,
        historial,
        contexto_hallazgos: this.getContextoHallazgos() || [],
      });
      const toolsEtiquetas = (res.herramientas_usadas || []).map(
        (t) => TOOL_LABELS[t] || t
      );
      this.messages.push({
        rol: "agente",
        texto: res.respuesta,
        herramientas: toolsEtiquetas,
        citas: res.citas_legales || [],
      });
    } catch (err) {
      this.messages.push({
        rol: "agente",
        texto:
          err?.message ||
          "No pude completar la consulta en este momento. Intenta nuevamente en unos segundos.",
        herramientas: [],
        citas: [],
        isError: true,
      });
    } finally {
      this.isSending = false;
      this._setSendingUI(false);
      this._renderMessages();
    }
  }

  _setSendingUI(loading) {
    if (this.els.btnSend) {
      this.els.btnSend.disabled = loading;
      this.els.btnSend.textContent = loading ? "Consultando..." : "Enviar";
    }
    if (this.els.input) {
      this.els.input.disabled = loading;
    }
    if (this.els.typingStatus) {
      this.els.typingStatus.classList.toggle("is-hidden", !loading);
    }
  }

  _renderMessages() {
    if (!this.els.messagesList) {
      return;
    }
    this.els.messagesList.innerHTML = this.messages
      .map((m) => {
        const cls = m.rol === "usuario" ? "msg-user" : m.isError ? "msg-agent msg-error" : "msg-agent";
        const toolsHtml =
          m.herramientas && m.herramientas.length > 0
            ? `<div class="agente-tools-row">${m.herramientas
                .map((t) => `<span class="agente-tool-tag">${this._esc(t)}</span>`)
                .join("")}</div>`
            : "";
        const citasHtml =
          m.citas && m.citas.length > 0
            ? `<div class="agente-citas-row">${m.citas
                .slice(0, 2)
                .map(
                  (c) =>
                    `<span class="agente-cita-pill">${this._esc(c.norma)} (${this._esc(c.articulo)})</span>`
                )
                .join("")}</div>`
            : "";
        return `
          <div class="agente-msg ${cls}">
            <div class="agente-msg-body">${this._formatText(m.texto)}</div>
            ${toolsHtml}
            ${citasHtml}
          </div>
        `;
      })
      .join("");
    this.els.messagesList.scrollTop = this.els.messagesList.scrollHeight;
  }

  _formatText(text) {
    return this._esc(text)
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replaceAll("\n", "<br>");
  }

  _esc(val) {
    return String(val ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }
}
