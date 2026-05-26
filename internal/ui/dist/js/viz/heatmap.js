// viz/heatmap.js — KMAX×THRESH style heatmap (spec view). Molten-gold scale by
// default: low = obsidian, high = bright gold; tones switchable.
// heatmap(grid, {rows,cols,xLabels,yLabels,tone='gold',format,min,max,xTitle,yTitle})
//   grid: 2D array grid[r][c] of numbers (row-major), or flat array + {rows,cols}.
import { svg, html, toneVar, isNum, tween, lerp, clamp, defaultFormat } from "./util.js";

const SIZE = 280;       // base viewBox; scales to container
const PAD_L = 34, PAD_B = 26, PAD_T = 8, PAD_R = 8;

export function heatmap(grid = [], opts = {}) {
  const state = {
    grid: toGrid(grid, opts),
    xLabels: opts.xLabels || null,
    yLabels: opts.yLabels || null,
    xTitle: opts.xTitle || "",
    yTitle: opts.yTitle || "",
    tone: opts.tone || "gold",
    format: typeof opts.format === "function" ? opts.format : defaultFormat,
    minOverride: isNum(opts.min) ? opts.min : null,
    maxOverride: isNum(opts.max) ? opts.max : null,
  };

  const rows = state.grid.length;
  const cols = rows ? state.grid[0].length : 0;
  const plotW = SIZE - PAD_L - PAD_R;
  const plotH = SIZE - PAD_T - PAD_B;

  const svgEl = svg("svg", { class: "viz-heat-svg", viewBox: `0 0 ${SIZE} ${SIZE}`, preserveAspectRatio: "xMidYMid meet" });
  svgEl.style.setProperty("--viz-tone", toneVar(state.tone));
  const cellG = svg("g", { class: "viz-heat-cells" });
  const axisG = svg("g", { class: "viz-heat-axes" });
  svgEl.appendChild(cellG);
  svgEl.appendChild(axisG);
  const root = html("figure.viz.viz-heat", { role: "img" }, svgEl);

  const extent = (g) => {
    let lo = Infinity, hi = -Infinity;
    for (const row of g) for (const v of row) { if (isNum(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    if (lo === hi) hi = lo + 1;
    return [state.minOverride != null ? state.minOverride : lo, state.maxOverride != null ? state.maxOverride : hi];
  };

  // map normalized 0..1 → an opacity (we layer one gold rect at varying alpha
  // over an inset well, which keeps everything token-driven, no literal ramps).
  const cells = [];
  function build() {
    while (cellG.firstChild) cellG.removeChild(cellG.firstChild);
    while (axisG.firstChild) axisG.removeChild(axisG.firstChild);
    cells.length = 0;
    if (!rows || !cols) return;
    const cw = plotW / cols, ch = plotH / rows;
    const gap = Math.min(1.5, cw * 0.06, ch * 0.06);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = PAD_L + c * cw, y = PAD_T + r * ch;
        // floor well + tone overlay
        cellG.appendChild(svg("rect", { class: "viz-heat-floor", x: x + gap / 2, y: y + gap / 2, width: Math.max(0, cw - gap), height: Math.max(0, ch - gap), rx: 1.5 }));
        const cell = svg("rect", { class: "viz-heat-cell", x: x + gap / 2, y: y + gap / 2, width: Math.max(0, cw - gap), height: Math.max(0, ch - gap), rx: 1.5, fill: "var(--viz-tone)" });
        cellG.appendChild(cell);
        cells.push({ el: cell, r, c });
      }
    }
    // axis labels
    const xl = state.xLabels || Array.from({ length: cols }, (_, i) => String(i));
    const yl = state.yLabels || Array.from({ length: rows }, (_, i) => String(i));
    const xStep = Math.ceil(cols / 8), yStep = Math.ceil(rows / 8);
    for (let c = 0; c < cols; c += xStep) {
      axisG.appendChild(svg("text", { class: "viz-heat-axislabel", x: PAD_L + (c + 0.5) * cw, y: SIZE - PAD_B + 12, "text-anchor": "middle" }, String(xl[c])));
    }
    for (let r = 0; r < rows; r += yStep) {
      axisG.appendChild(svg("text", { class: "viz-heat-axislabel", x: PAD_L - 6, y: PAD_T + (r + 0.5) * ch, "text-anchor": "end", "dominant-baseline": "central" }, String(yl[r])));
    }
    if (state.xTitle) axisG.appendChild(svg("text", { class: "viz-heat-title", x: PAD_L + plotW / 2, y: SIZE - 2, "text-anchor": "middle" }, state.xTitle));
    if (state.yTitle) axisG.appendChild(svg("text", { class: "viz-heat-title", x: 9, y: PAD_T + plotH / 2, "text-anchor": "middle", transform: `rotate(-90 9 ${PAD_T + plotH / 2})` }, state.yTitle));
  }

  const draw = (g, grow = 1) => {
    const [lo, hi] = extent(g);
    const span = hi - lo || 1;
    for (const cell of cells) {
      const v = g[cell.r] && g[cell.r][cell.c];
      if (!isNum(v)) { cell.el.style.opacity = "0"; continue; }
      const t = clamp((v - lo) / span, 0, 1);
      // gentle gamma so mid values still glow; floor of 0.06 so cells never vanish
      const o = (0.06 + 0.94 * Math.pow(t, 0.75)) * grow;
      cell.el.style.opacity = o.toFixed(3);
    }
  };

  const aria = () => {
    if (!rows || !cols) { root.setAttribute("aria-label", "Heatmap: no data."); return; }
    const [lo, hi] = extent(state.grid);
    // find peak cell
    let max = -Infinity, mr = 0, mc = 0;
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) { const v = state.grid[r][c]; if (isNum(v) && v > max) { max = v; mr = r; mc = c; } }
    const xl = state.xLabels || null, yl = state.yLabels || null;
    root.setAttribute("aria-label",
      `Heatmap ${rows} by ${cols}${state.yTitle ? " of " + state.yTitle + " vs " + state.xTitle : ""}, values ${state.format(lo)} to ${state.format(hi)}; peak ${state.format(max)} at ${yl ? yl[mr] : "row " + mr}, ${xl ? xl[mc] : "col " + mc}.`);
  };

  build();
  aria();
  let stop = null;
  draw(state.grid, 0);
  requestAnimationFrame(() => { stop && stop(); stop = tween(700, (t) => draw(state.grid, t), () => draw(state.grid, 1)); });

  root.update = (next, nextOpts = {}) => {
    const ng = toGrid(next, { rows, cols, ...nextOpts });
    const from = state.grid.map((row) => row.slice());
    // only retarget if dimensions match; else rebuild
    if (ng.length === rows && (ng[0] || []).length === cols) {
      state.grid = ng;
      aria();
      stop && stop();
      stop = tween(440, (t) => {
        const mix = ng.map((row, r) => row.map((v, c) => (isNum(v) && isNum(from[r] && from[r][c]) ? lerp(from[r][c], v, t) : v)));
        draw(mix, 1);
      }, () => draw(ng, 1));
    } else {
      // dimension change: caller should recreate; we degrade by redrawing current
      state.grid = ng;
    }
    return root;
  };
  root.destroy = () => stop && stop();
  return root;
}

function toGrid(input, opts = {}) {
  if (Array.isArray(input) && input.length && Array.isArray(input[0])) {
    return input.map((row) => row.map((v) => (isNum(v) ? v : NaN)));
  }
  // flat array + rows/cols
  if (Array.isArray(input) && isNum(opts.rows) && isNum(opts.cols)) {
    const out = [];
    for (let r = 0; r < opts.rows; r++) {
      const row = [];
      for (let c = 0; c < opts.cols; c++) { const v = input[r * opts.cols + c]; row.push(isNum(v) ? v : NaN); }
      out.push(row);
    }
    return out;
  }
  return [];
}
