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

const QUICK_CHIPS_BY_ROLE = {
  dueno_mype: [
    "¿Qué debo corregir hoy sin gastar dinero?",
    "¿Me corresponde Comité o Supervisor SST?",
    "¿Cuánto ahorro si subsano a tiempo?",
  ],
  supervisor_sst: [
    "Resúmeme los hallazgos críticos para dejarle al dueño",
    "¿Qué artículos exactos sustentan las alertas de hoy?",
    "¿Qué obligaciones aplican a este local según su tamaño?",
  ],
};

function escaparHtml(valor) {
  return String(valor ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function aplicarFormatoInline(lineaEscapada) {
  let out = lineaEscapada;
  // 1. Código inline `texto`
  out = out.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  // 2. Negrita + cursiva ***texto***
  out = out.replace(/\*\*\*([^*\n]+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  // 3. Negrita **texto** o __texto__
  out = out.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/__([^_\n]+?)__/g, "<strong>$1</strong>");
  // 4. Cursiva *texto* sin capturar asteriscos sueltos
  out = out.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>");
  return out;
}

/**
 * Convierte Markdown básico de forma segura:
 * 1) Escapa HTML para evitar XSS,
 * 2) Agrupa listas (- / * y numeradas 1. 2.),
 * 3) Agrupa párrafos y saltos simples,
 * 4) Aplica formato inline (code, bold+italic, bold, italic).
 */
export function renderMarkdownSeguro(texto) {
  const normalizado = escaparHtml(texto).replace(/\r\n?/g, "\n").trim();
  if (!normalizado) {
    return "";
  }

  const lineas = normalizado.split("\n");
  const bloques = [];
  let parrafoActual = [];
  let listaTipo = null; // "ul" | "ol" | null
  let listaItems = [];

  const cerrarParrafo = () => {
    if (parrafoActual.length > 0) {
      bloques.push(`<p>${parrafoActual.map(aplicarFormatoInline).join("<br>")}</p>`);
      parrafoActual = [];
    }
  };

  const cerrarLista = () => {
    if (listaTipo && listaItems.length > 0) {
      const itemsHtml = listaItems
        .map((item) => `<li>${aplicarFormatoInline(item)}</li>`)
        .join("");
      bloques.push(`<${listaTipo}>${itemsHtml}</${listaTipo}>`);
    }
    listaTipo = null;
    listaItems = [];
  };

  for (const rawLine of lineas) {
    const line = rawLine.trim();
    if (!line) {
      cerrarParrafo();
      cerrarLista();
      continue;
    }

    const matchUl = line.match(/^[-*]\s+(.+)$/);
    if (matchUl) {
      cerrarParrafo();
      if (listaTipo !== "ul") {
        cerrarLista();
        listaTipo = "ul";
      }
      listaItems.push(matchUl[1]);
      continue;
    }

    const matchOl = line.match(/^\d+\.\s+(.+)$/);
    if (matchOl) {
      cerrarParrafo();
      if (listaTipo !== "ol") {
        cerrarLista();
        listaTipo = "ol";
      }
      listaItems.push(matchOl[1]);
      continue;
    }

    cerrarLista();
    parrafoActual.push(line);
  }

  cerrarParrafo();
  cerrarLista();
  return bloques.join("");
}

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
    const rol = this.getPerfil?.()?.rol_usuario === "supervisor_sst" ? "supervisor_sst" : "dueno_mype";
    const chips = QUICK_CHIPS_BY_ROLE[rol] || QUICK_CHIPS_BY_ROLE.dueno_mype;
    this.els.quickChips.innerHTML = chips.map(
      (q) => `<button type="button" class="agente-chip" data-agente-q="${this._esc(q)}">${this._esc(q)}</button>`
    ).join("");
  }

  syncRole() {
    this._renderQuickChips();
    if (this.messages.length > 0) {
      this.ensureBriefing(true);
    }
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
    this.els.messagesList.innerHTML = "";
    for (const m of this.messages) {
      const msgEl = document.createElement("div");
      const cls =
        m.rol === "usuario"
          ? "msg-user"
          : m.isError
          ? "msg-agent msg-error"
          : "msg-agent";
      msgEl.className = `agente-msg ${cls}`;

      const bodyEl = document.createElement("div");
      bodyEl.className = "agente-msg-body";
      if (m.rol === "usuario") {
        bodyEl.textContent = String(m.texto ?? "");
      } else {
        bodyEl.innerHTML = renderMarkdownSeguro(m.texto);
      }
      msgEl.appendChild(bodyEl);

      if (m.herramientas && m.herramientas.length > 0) {
        const toolsRow = document.createElement("div");
        toolsRow.className = "agente-tools-row";
        for (const t of m.herramientas) {
          const span = document.createElement("span");
          span.className = "agente-tool-tag";
          span.textContent = String(t);
          toolsRow.appendChild(span);
        }
        msgEl.appendChild(toolsRow);
      }

      if (m.citas && m.citas.length > 0) {
        const citasRow = document.createElement("div");
        citasRow.className = "agente-citas-row";
        for (const c of m.citas.slice(0, 2)) {
          const span = document.createElement("span");
          span.className = "agente-cita-pill";
          span.textContent = `${c.norma} (${c.articulo})`;
          citasRow.appendChild(span);
        }
        msgEl.appendChild(citasRow);
      }

      this.els.messagesList.appendChild(msgEl);
    }
    this.els.messagesList.scrollTop = this.els.messagesList.scrollHeight;
  }

  _esc(val) {
    return escaparHtml(val);
  }
}
