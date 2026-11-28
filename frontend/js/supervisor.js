/**
 * Lógica de la Vista Espejo Móvil (/supervisor) sincronizada cada 3s con RAM.
 */

import {
  actualizarEstadoAlerta,
  limpiarAlertas,
  obtenerAlertas,
} from "/static/js/api_client.js";
import { CanvasOverlay } from "/static/js/canvas_overlay.js";

const els = {
  connBadge: document.getElementById("sup-conn-badge"),
  btnAudio: document.getElementById("btn-sup-audio"),
  audioHint: document.getElementById("sup-audio-hint"),
  btnClear: document.getElementById("btn-sup-clear"),
  errorBox: document.getElementById("sup-error"),
  errorText: document.getElementById("sup-error-text"),
  alertsList: document.getElementById("sup-alerts-list"),
};

const state = {
  audioEnabled: false,
  seenIds: new Set(),
  initialized: false,
  alertas: [],
};

function esc(v) {
  return String(v ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function activarAudioYVibracion() {
  state.audioEnabled = true;
  els.btnAudio.textContent = "Sonido y vibración activos";
  els.btnAudio.disabled = true;
  els.audioHint.textContent = "Listo: este teléfono vibrará y leerá en voz alta las alertas críticas nuevas.";

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (AudioCtx) {
    try {
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0.01;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.05);
    } catch {
      // Ignorar si no está disponible
    }
  }
  navigator.vibrate?.(120);
}

function notificarNuevaAlerta(alerta) {
  if (!state.audioEnabled) {
    return;
  }
  const h = alerta.hallazgos_criticos?.[0];
  if (!h) {
    return;
  }
  navigator.vibrate?.(alerta.gravedad_maxima === "MUY_GRAVE" ? [250, 100, 250, 100, 300] : [200, 100, 200]);

  if ("speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(
        `Alerta en ${alerta.resumen_mtpe?.rubro_etiqueta || "local"}. ${h.titulo}. ${h.accion_correctiva}`
      );
      utter.lang = "es-PE";
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignorar errores de síntesis
    }
  }
}

function formatearHora(iso) {
  try {
    return new Date(iso).toLocaleTimeString("es-PE", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

function renderAlertas() {
  if (!state.alertas.length) {
    els.alertsList.innerHTML = `
      <div class="card">
        <p><strong>No hay alertas registradas en esta sesión.</strong></p>
        <p class="muted-text">
          Cuando el Modo Vigía detecte un riesgo grave o muy grave, aparecerá aquí automáticamente.
        </p>
      </div>
    `;
    return;
  }

  els.alertsList.innerHTML = state.alertas
    .map((a) => {
      const principal = a.hallazgos_criticos[0] || {};
      const sev = a.gravedad_maxima;
      const sevLabel = sev === "MUY_GRAVE" ? "▲ MUY GRAVE" : "● GRAVE";
      const esActiva = a.estado === "ACTIVA";
      const estadoTxt =
        a.estado === "ATENDIDA"
          ? "Ya atendida"
          : a.estado === "FALSA_ALARMA"
          ? "Falsa alarma"
          : "Alerta activa";

      return `
        <article class="card hallazgo-card sev-${esc(sev)} ${esActiva ? "" : "is-dismissed"}">
          <div class="badges-row">
            <span class="badge badge-sev-${esc(sev)}">${sevLabel}</span>
            <span class="badge badge-cost">${esc(a.id_alerta)} · ${esc(formatearHora(a.timestamp_iso))}</span>
            <span class="badge ${esActiva ? "badge-certeza" : "badge-cost"}">${estadoTxt}</span>
          </div>
          <p class="muted-text">
            ${esc(a.resumen_mtpe?.rubro_etiqueta)} · ${esc(a.perfil?.region)}
          </p>
          <div class="canvas-stage sup-canvas-stage">
            <canvas id="sup-canvas-${esc(a.id_alerta)}" aria-label="Captura de alerta ${esc(a.id_alerta)}"></canvas>
          </div>
          <h3 class="hallazgo-title">${esc(principal.titulo || "Riesgo detectado")}</h3>
          <p>${esc(principal.descripcion_simple || "")}</p>
          <div class="accion-box">
            <strong>Qué hacer ahora</strong>
            <span>${esc(principal.accion_correctiva || "")}</span>
          </div>
          ${
            esActiva
              ? `<div class="hallazgo-actions">
                   <button type="button" class="btn btn-primary" data-sup-id="${esc(a.id_alerta)}" data-sup-estado="ATENDIDA">
                     Ya se corrigió
                   </button>
                   <button type="button" class="btn btn-outline" data-sup-id="${esc(a.id_alerta)}" data-sup-estado="FALSA_ALARMA">
                     Falsa alarma
                   </button>
                 </div>`
              : ""
          }
        </article>
      `;
    })
    .join("");

  // Dibujar cada snapshot + recuadros box_2d en su canvas
  for (const a of state.alertas) {
    const canvas = document.getElementById(`sup-canvas-${a.id_alerta}`);
    if (canvas && a.snapshot_base64) {
      const ov = new CanvasOverlay(canvas, null);
      ov.load(`data:image/jpeg;base64,${a.snapshot_base64}`, a.hallazgos_criticos || []);
    }
  }
}

async function refrescarAlertas() {
  try {
    const nuevas = await obtenerAlertas();
    els.connBadge.textContent = "Conectado en vivo";
    els.connBadge.className = "conn-badge conn-live";
    els.errorBox.classList.add("is-hidden");

    const prevSignature = JSON.stringify(state.alertas.map((x) => `${x.id_alerta}:${x.estado}`));
    const nextSignature = JSON.stringify(nuevas.map((x) => `${x.id_alerta}:${x.estado}`));

    if (state.initialized) {
      for (const a of nuevas) {
        if (!state.seenIds.has(a.id_alerta) && a.estado === "ACTIVA") {
          notificarNuevaAlerta(a);
          break;
        }
      }
    }

    nuevas.forEach((a) => state.seenIds.add(a.id_alerta));
    state.initialized = true;
    state.alertas = nuevas;

    if (prevSignature !== nextSignature || nuevas.length === 0) {
      renderAlertas();
    }
  } catch {
    els.connBadge.textContent = "Reconectando...";
    els.connBadge.className = "conn-badge conn-offline";
  }
}

els.btnAudio.addEventListener("click", activarAudioYVibracion);

els.btnClear.addEventListener("click", async () => {
  try {
    await limpiarAlertas();
    state.alertas = [];
    state.seenIds.clear();
    renderAlertas();
  } catch (err) {
    els.errorText.textContent = err.message || "No se pudo limpiar el historial.";
    els.errorBox.classList.remove("is-hidden");
  }
});

els.alertsList.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-sup-id]");
  if (!btn) {
    return;
  }
  const id = btn.dataset.supId;
  const estado = btn.dataset.supEstado;
  try {
    await actualizarEstadoAlerta(id, estado);
    await refrescarAlertas();
  } catch (err) {
    els.errorText.textContent = err.message || "No se pudo actualizar el estado.";
    els.errorBox.classList.remove("is-hidden");
  }
});

refrescarAlertas();
window.setInterval(refrescarAlertas, 3000);
