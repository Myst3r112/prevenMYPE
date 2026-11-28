/**
 * Renderizado accesible del reporte de prevención, lenguaje cotidiano y exportación Pre-IPERC.
 */

const ETIQUETAS_SEVERIDAD = {
  MUY_GRAVE: "▲ MUY GRAVE",
  GRAVE: "● GRAVE",
  LEVE: "■ LEVE",
};

const ETIQUETAS_COSTO = {
  CERO_INMEDIATO: "S/ 0 — Hazlo hoy",
  BAJO_MENOR_150: "Bajo (< S/ 150)",
  MEDIO_150_600: "Medio (S/ 150–600)",
  INVERSION_MAYOR_600: "Inversión (> S/ 600)",
};

const ETIQUETAS_CERTEZA = {
  CONFIRMADO_VISUAL: "Confirmado en imagen",
  DECLARADO_POR_USUARIO: "Declarado por usuario (Audio / Entrevista)",
};

function esc(valor) {
  return String(valor ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatoSoles(monto) {
  return `S/ ${Number(monto || 0).toLocaleString("es-PE", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

function traducirCategoria(cat) {
  if (String(cat || "").trim().toUpperCase() === "EPP") {
    return "Equipos de protección";
  }
  return cat || "General";
}

function formatoTiempoVideo(segundos) {
  const total = Math.max(0, Math.floor(Number(segundos) || 0));
  const mins = String(Math.floor(total / 60)).padStart(2, "0");
  const secs = String(total % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

export function renderResumenImpacto(container, reporte) {
  const mtpe = reporte.resumen_mtpe;
  const sun = reporte.simulacion_sunafil;

  const topAcc = mtpe.top_causas_accidentes.length
    ? mtpe.top_causas_accidentes
        .map((c) => `<li>${esc(c.nombre)} (${c.casos})</li>`)
        .join("")
    : "<li>Sin registros específicos en el filtro</li>";

  const topEnf = mtpe.top_enfermedades.length
    ? mtpe.top_enfermedades
        .map((c) => `<li>${esc(c.nombre)} (${c.casos})</li>`)
        .join("")
    : "<li>Sin enfermedades notificadas en el filtro</li>";

  const alertaNoMypeHtml = sun.alerta_no_mype
    ? `<div class="alerta-no-mype">${esc(sun.alerta_no_mype)}</div>`
    : "";

  container.innerHTML = `
    <article class="card impact-card">
      <h3>Historial oficial en tu rubro (MTPE 2012–2024)</h3>
      <p class="muted-text">${esc(mtpe.alcance_filtro)}</p>
      <div class="kpi-row">
        <div class="kpi-item">
          <span class="kpi-value kpi-value-danger">${mtpe.total_accidentes_mortales}</span>
          <span class="kpi-label">Accidentes mortales notificados</span>
        </div>
        <div class="kpi-item">
          <span class="kpi-value">${mtpe.total_enfermedades_ocupacionales}</span>
          <span class="kpi-label">Enfermedades ocupacionales</span>
        </div>
      </div>
      <p><strong>Causas principales:</strong></p>
      <ul class="mini-list">${topAcc}</ul>
      <p><strong>Enfermedades frecuentes:</strong></p>
      <ul class="mini-list">${topEnf}</ul>
      <p class="field-help">${esc(reporte.nota_metodologica_mtpe)}</p>
    </article>

    <article class="card impact-card">
      <h3>Exposición máxima estimada SUNAFIL 2026 (UIT ${formatoSoles(sun.uit_2026_soles)})</h3>
      <p class="muted-text">Escala aplicada: ${esc(sun.tipo_empresa)} · rango ${esc(sun.rango_escala_aplicado)}</p>
      <div class="kpi-row">
        <div class="kpi-item">
          <span class="kpi-value kpi-value-danger">${formatoSoles(sun.total_soles)}</span>
          <span class="kpi-label">Exposición máxima (${sun.total_uit} UIT)</span>
        </div>
        <div class="kpi-item">
          <span class="kpi-value kpi-value-ok">${formatoSoles(sun.monto_reducido_soles)}</span>
          <span class="kpi-label">Si corriges a tiempo (30% · Art. 40 Ley 28806)</span>
        </div>
      </div>
      <p><strong>Ahorro estimado al subsanar a tiempo:</strong> ${formatoSoles(sun.ahorro_estimado_soles)}</p>
      ${alertaNoMypeHtml}
    </article>
  `;
}

export function renderHallazgos(
  container,
  countBadge,
  hallazgos,
  dismissedSet,
  selectedId,
  esVideo = false
) {
  const activos = hallazgos.filter((h) => !dismissedSet.has(h.id_hallazgo)).length;
  countBadge.textContent = `${activos} activos de ${hallazgos.length}`;

  if (hallazgos.length === 0) {
    container.innerHTML = `
      <div class="card">
        <p><strong>No se detectaron riesgos visibles en esta toma.</strong></p>
        <p class="muted-text">
          Recuerda revisar zonas fuera del ángulo de la foto y validar ruido, ventilación y documentación.
        </p>
      </div>
    `;
    return;
  }

  container.innerHTML = hallazgos
    .map((h) => {
      const isDismissed = dismissedSet.has(h.id_hallazgo);
      const isSelected = selectedId === h.id_hallazgo;
      const sevLabel = ETIQUETAS_SEVERIDAD[h.gravedad_sunafil] || h.gravedad_sunafil;
      const costLabel = ETIQUETAS_COSTO[h.costo_estimado_tier] || h.costo_estimado_tier;
      const certLabel = ETIQUETAS_CERTEZA[h.nivel_certeza] || h.nivel_certeza;

      const citasHtml = h.citas_legales?.length
        ? h.citas_legales
            .map(
              (c) => `
              <div class="cita-item">
                <strong>${esc(c.norma)} — ${esc(c.articulo)}</strong>
                <div><em>${esc(c.tema)}</em></div>
                <p>${esc(c.texto)}</p>
              </div>
            `
            )
            .join("")
        : "<p class='muted-text'>Respaldo general: Principio de Prevención (Ley N.° 29783).</p>";

      return `
        <article class="hallazgo-card sev-${esc(h.gravedad_sunafil)} ${isSelected ? "is-highlighted" : ""} ${
          isDismissed ? "is-dismissed" : ""
        }" data-hallazgo-id="${esc(h.id_hallazgo)}">
          <div class="badges-row">
            <span class="badge badge-sev-${esc(h.gravedad_sunafil)}">${esc(sevLabel)}</span>
            <span class="badge badge-cost">${esc(costLabel)}</span>
            <span class="badge badge-certeza">${esc(certLabel)}</span>
            <span class="badge badge-cost">${esc(h.id_hallazgo)} · ${esc(traducirCategoria(h.categoria_sst))}</span>
          </div>
          <h4 class="hallazgo-title">${esc(h.titulo)}</h4>
          <p>${esc(h.descripcion_simple)}</p>
          <div class="accion-box">
            <strong>Qué hacer ahora</strong>
            <span>${esc(h.accion_correctiva)}</span>
          </div>
          <details class="legal-details">
            <summary>Ver respaldo legal</summary>
            ${citasHtml}
          </details>
          <div class="hallazgo-actions no-print">
            ${
              esVideo && typeof h.timestamp_segundos === "number" && h.timestamp_segundos >= 0
                ? `<button type="button" class="btn btn-outline btn-sm" data-seek-sec="${h.timestamp_segundos}">
                     Ir al ${esc(formatoTiempoVideo(h.timestamp_segundos))}
                   </button>`
                : !esVideo && Array.isArray(h.box_2d) && h.box_2d.length === 4
                ? `<button type="button" class="btn btn-outline btn-sm" data-focus-id="${esc(h.id_hallazgo)}">
                     Ubicar en foto
                   </button>`
                : ""
            }
            <button type="button" class="btn btn-secondary btn-sm" data-dismiss-id="${esc(h.id_hallazgo)}">
              ${isDismissed ? "Deshacer (volver a mostrar)" : "Ya lo corregí / No aplica"}
            </button>
          </div>
        </article>
      `;
    })
    .join("");
}

export function renderObligaciones(container, obligaciones) {
  const registrosHtml = obligaciones.registros_obligatorios_detalle
    .map((reg) => `<li>${esc(reg)}</li>`)
    .join("");

  container.innerHTML = `
    <h3>Obligaciones de tu negocio según tu cantidad de trabajadores</h3>
    <div class="obligaciones-grid">
      <p><strong>Órgano requerido:</strong> ${esc(obligaciones.organo_sst_requerido)}</p>
      <p>
        <strong>Reglamento Interno de SST (RISST):</strong>
        ${obligaciones.requiere_risst ? "Sí es obligatorio (20 o más trabajadores)" : "No es obligatorio (menos de 20 trabajadores)"}
      </p>
      <p>
        <strong>Registros obligatorios (${obligaciones.registros_obligatorios_cantidad}):</strong>
        ${esc(obligaciones.norma_registros)}
      </p>
      <ul class="mini-list">${registrosHtml}</ul>
      <p class="field-help">${esc(obligaciones.nota_legal)}</p>
    </div>
  `;
}

export function renderPreIPERC(tbody, preIperc, dismissedSet) {
  const filasVisibles = preIperc.filter((f) => !dismissedSet.has(f.id_hallazgo));
  if (filasVisibles.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7">No hay hallazgos activos para listar en el borrador.</td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filasVisibles
    .map(
      (f) => `
      <tr>
        <td><strong>${esc(f.id_hallazgo)}</strong></td>
        <td>${esc(f.peligro_identificado)}</td>
        <td>${esc(f.riesgo_asociado)}</td>
        <td>${esc(ETIQUETAS_SEVERIDAD[f.nivel_riesgo_sunafil] || f.nivel_riesgo_sunafil)}</td>
        <td>${esc(f.medida_control_propuesta)}</td>
        <td>${esc(ETIQUETAS_COSTO[f.costo_estimado_tier] || f.costo_estimado_tier)}</td>
        <td>${esc(f.norma_referencia)}</td>
      </tr>
    `
    )
    .join("");
}

function csvCell(valor) {
  const text = String(valor ?? "").replaceAll('"', '""');
  return `"${text}"`;
}

export function descargarPreIpercCSV(reporte, dismissedSet) {
  const filas = reporte.pre_iperc.filter((f) => !dismissedSet.has(f.id_hallazgo));
  const encabezados = [
    "Codigo",
    "Peligro identificado",
    "Riesgo asociado",
    "Gravedad SUNAFIL",
    "Medida de control propuesta",
    "Costo estimado",
    "Norma de referencia",
  ];
  const lineas = [encabezados.map(csvCell).join(",")];

  for (const f of filas) {
    lineas.push(
      [
        f.id_hallazgo,
        f.peligro_identificado,
        f.riesgo_asociado,
        ETIQUETAS_SEVERIDAD[f.nivel_riesgo_sunafil] || f.nivel_riesgo_sunafil,
        f.medida_control_propuesta,
        ETIQUETAS_COSTO[f.costo_estimado_tier] || f.costo_estimado_tier,
        f.norma_referencia,
      ]
        .map(csvCell)
        .join(",")
    );
  }

  const bom = "\uFEFF";
  const blob = new Blob([bom + lineas.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const fecha = new Date().toISOString().slice(0, 10);
  link.href = url;
  link.download = `prevenmype-plan-basico-${reporte.perfil.rubro_ui}-${fecha}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
