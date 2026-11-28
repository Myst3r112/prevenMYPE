/**
 * Visor interactivo <canvas> que escala coordenadas box_2d [ymin, xmin, ymax, xmax] (0..1000)
 * al tamaño renderizado de la foto y sincroniza clics con las tarjetas de hallazgos.
 */

const COLORES_SEVERIDAD = {
  MUY_GRAVE: { stroke: "#991b1b", fill: "rgba(153, 27, 27, 0.16)", badge: "#991b1b" },
  GRAVE: { stroke: "#9a3412", fill: "rgba(154, 52, 18, 0.16)", badge: "#9a3412" },
  LEVE: { stroke: "#334155", fill: "rgba(51, 65, 85, 0.16)", badge: "#334155" },
};

export class CanvasOverlay {
  constructor(canvasEl, onSelectCallback) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext("2d");
    this.onSelect = onSelectCallback;
    this.image = null;
    this.hallazgos = [];
    this.dismissed = new Set();
    this.selectedId = null;
    this.showBoxes = true;
    this.renderedBoxes = [];

    this._handleClick = this._handleClick.bind(this);
    this._handleResize = () => this.draw();
    this.canvas.addEventListener("click", this._handleClick);
    window.addEventListener("resize", this._handleResize);
  }

  load(imageUrl, hallazgos) {
    this.hallazgos = Array.isArray(hallazgos) ? hallazgos : [];
    this.selectedId = null;
    this.dismissed = new Set();

    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        this.image = img;
        this.draw();
        resolve();
      };
      img.onerror = () => reject(new Error("No se pudo mostrar la imagen en el visor."));
      img.src = imageUrl;
    });
  }

  setVisible(visible) {
    this.showBoxes = Boolean(visible);
    this.draw();
  }

  setDismissed(dismissedSet) {
    this.dismissed = new Set(dismissedSet);
    if (this.selectedId && this.dismissed.has(this.selectedId)) {
      this.selectedId = null;
    }
    this.draw();
  }

  select(idHallazgo) {
    this.selectedId = idHallazgo;
    this.draw();
  }

  draw() {
    if (!this.image || !this.ctx) {
      return;
    }
    const parentWidth = this.canvas.parentElement?.clientWidth || 640;
    const maxW = Math.min(parentWidth, 860);
    const ratio = this.image.height / this.image.width;
    const cssW = Math.max(240, Math.round(maxW));
    const cssH = Math.max(180, Math.round(cssW * ratio));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.style.width = `${cssW}px`;
    this.canvas.style.height = `${cssH}px`;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);

    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.drawImage(this.image, 0, 0, cssW, cssH);

    this.renderedBoxes = [];
    if (!this.showBoxes) {
      return;
    }

    for (const h of this.hallazgos) {
      if (this.dismissed.has(h.id_hallazgo) || !Array.isArray(h.box_2d) || h.box_2d.length !== 4) {
        continue;
      }
      const [ymin, xmin, ymax, xmax] = h.box_2d;
      const x = (xmin / 1000) * cssW;
      const y = (ymin / 1000) * cssH;
      const w = ((xmax - xmin) / 1000) * cssW;
      const hPx = ((ymax - ymin) / 1000) * cssH;
      if (w <= 2 || hPx <= 2) {
        continue;
      }

      const palette = COLORES_SEVERIDAD[h.gravedad_sunafil] || COLORES_SEVERIDAD.LEVE;
      const isSelected = this.selectedId === h.id_hallazgo;

      ctx.fillStyle = isSelected ? "rgba(15, 76, 129, 0.24)" : palette.fill;
      ctx.fillRect(x, y, w, hPx);

      ctx.lineWidth = isSelected ? 4 : 2.5;
      ctx.strokeStyle = isSelected ? "#0f4c81" : palette.stroke;
      ctx.strokeRect(x, y, w, hPx);

      // Etiqueta legible [H-01]
      const label = h.id_hallazgo;
      ctx.font = "bold 13px system-ui, sans-serif";
      const textWidth = ctx.measureText(label).width;
      const badgeW = textWidth + 12;
      const badgeH = 22;
      const badgeY = y >= badgeH + 2 ? y - badgeH : y + 2;

      ctx.fillStyle = isSelected ? "#0f4c81" : palette.badge;
      ctx.fillRect(x, badgeY, badgeW, badgeH);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(label, x + 6, badgeY + 15);

      this.renderedBoxes.push({ id: h.id_hallazgo, x, y, w, h: hPx });
    }
  }

  _handleClick(event) {
    if (!this.showBoxes || this.renderedBoxes.length === 0) {
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const cx = event.clientX - rect.left;
    const cy = event.clientY - rect.top;

    // Priorizar el recuadro más pequeño si hay traslape
    const matches = this.renderedBoxes
      .filter((b) => cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h)
      .sort((a, b) => a.w * a.h - b.w * b.h);

    if (matches.length > 0 && typeof this.onSelect === "function") {
      this.select(matches[0].id);
      this.onSelect(matches[0].id);
    }
  }
}
