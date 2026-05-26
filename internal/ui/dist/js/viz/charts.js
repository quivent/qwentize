// viz/charts.js — line() and bars(): axis-light chart primitives in the Aurum key.
import {
  svg, html, toneVar, TONE_CYCLE, cleanNums, smoothPath, uid, tween, lerpArr, lerp, isNum, defaultFormat,
} from "./util.js";

// line(series, {height,width,tones,labels,format,smooth,fill})
//   series: [n,...] OR [{label,tone,data:[...]}] OR [[...],[...]] multi-line
export function line(series = [], opts = {}) {
  const state = {
    series: normLines(series, opts),
    w: isNum(opts.width) ? opts.width : 360,
    h: isNum(opts.height) ? opts.height : 160,
    smooth: opts.smooth !== false,
    fill: !!opts.fill,
    format: typeof opts.format === "function" ? opts.format : defaultFormat,
  };
  const PADX = 6, PADT = 8, PADB = 8;

  const svgEl = svg("svg", {
    class: "viz-line-svg", viewBox: `0 0 ${state.w} ${state.h}`, preserveAspectRatio: "none",
  });
  // baseline grid (3 faint rules)
  const grid = svg("g", { class: "viz-line-grid" });
  for (let i = 0; i < 3; i++) {
    const y = PADT + ((state.h - PADT - PADB) * i) / 2;
    grid.appendChild(svg("line", { x1: 0, x2: state.w, y1: y, y2: y, class: "viz-line-rule" }));
  }
  svgEl.appendChild(grid);
  const root = html("figure.viz.viz-line", { role: "img" }, svgEl);

  const lines = state.series.map((s) => {
    const tv = toneVar(s.tone);
    let fillEl = null;
    if (state.fill) {
      const gid = uid("ln-grad");
      svgEl.appendChild(svg("defs", null,
        svg("linearGradient", { id: gid, x1: "0%", y1: "0%", x2: "0%", y2: "100%" },
          svg("stop", { offset: "0%", "stop-color": tv, "stop-opacity": "0.26" }),
          svg("stop", { offset: "100%", "stop-color": tv, "stop-opacity": "0" }))));
      fillEl = svg("path", { class: "viz-line-area", fill: `url(#${gid})` });
      svgEl.appendChild(fillEl);
    }
    const path = svg("path", { class: "viz-line-path", stroke: tv });
    svgEl.appendChild(path);
    return { path, fillEl, s };
  });

  // shared y-domain across series
  const domain = (allData) => {
    let lo = Infinity, hi = -Infinity;
    for (const d of allData) for (const v of d) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    if (lo === hi) { lo -= 1; hi += 1; }
    return [lo, hi];
  };

  const draw = (allData) => {
    const [lo, hi] = domain(allData);
    const span = hi - lo;
    const innerW = state.w - PADX * 2;
    const innerH = state.h - PADT - PADB;
    lines.forEach((ln, i) => {
      const arr = allData[i] || [];
      const n = arr.length;
      if (!n) { ln.path.setAttribute("d", ""); ln.fillEl && ln.fillEl.setAttribute("d", ""); return; }
      const pts = arr.map((v, j) => [
        PADX + (n === 1 ? innerW / 2 : (j / (n - 1)) * innerW),
        PADT + innerH - ((v - lo) / span) * innerH,
      ]);
      const d = state.smooth ? smoothPath(pts) : "M " + pts.map((p) => p.join(" ")).join(" L ");
      ln.path.setAttribute("d", d);
      if (ln.fillEl) ln.fillEl.setAttribute("d", `${d} L ${pts[n - 1][0]} ${state.h - PADB} L ${pts[0][0]} ${state.h - PADB} Z`);
    });
  };

  const dataOf = () => state.series.map((s) => s.data);

  const aria = () => {
    if (!state.series.length) { root.setAttribute("aria-label", "Line chart: no data."); return; }
    const parts = state.series.map((s) => {
      if (!s.data.length) return `${s.label || "series"}: empty`;
      return `${s.label || "series"} from ${state.format(s.data[0])} to ${state.format(s.data[s.data.length - 1])}`;
    });
    root.setAttribute("aria-label", `Line chart of ${state.series.length} series: ${parts.join("; ")}.`);
  };

  let stop = null;
  draw(dataOf());
  aria();
  requestAnimationFrame(() => {
    // draw-in via dash sweep on each line
    const lens = lines.map((ln) => { try { return ln.path.getTotalLength(); } catch { return 0; } });
    if (lens.every((l) => !l)) return;
    lines.forEach((ln, i) => { if (lens[i]) { ln.path.style.strokeDasharray = `${lens[i]}`; ln.path.style.strokeDashoffset = `${lens[i]}`; } if (ln.fillEl) ln.fillEl.style.opacity = "0"; });
    stop && stop();
    stop = tween(680, (t) => {
      lines.forEach((ln, i) => { if (lens[i]) ln.path.style.strokeDashoffset = `${lens[i] * (1 - t)}`; if (ln.fillEl) ln.fillEl.style.opacity = `${t}`; });
    }, () => lines.forEach((ln) => { ln.path.style.strokeDasharray = "none"; }));
  });

  root.update = (next) => {
    const from = dataOf();
    const ns = normLines(next, { tones: state.series.map((s) => s.tone), labels: state.series.map((s) => s.label) });
    state.series = ns.length ? ns.slice(0, lines.length) : state.series;
    // pad to existing line count
    while (state.series.length < lines.length) state.series.push({ ...state.series[0], data: [] });
    const to = dataOf();
    aria();
    stop && stop();
    lines.forEach((ln) => { ln.path.style.strokeDasharray = "none"; if (ln.fillEl) ln.fillEl.style.opacity = "1"; });
    stop = tween(440, (t) => draw(to.map((d, i) => lerpArr(from[i] || [], d, t))), () => draw(to));
    return root;
  };
  root.destroy = () => stop && stop();
  return root;
}

// bars(data, {height,width,tone,tones,labels,format,horizontal})
//   data: [n,...] OR [{label,value,tone}]
export function bars(data = [], opts = {}) {
  const state = {
    items: normBars(data, opts),
    w: isNum(opts.width) ? opts.width : 320,
    h: isNum(opts.height) ? opts.height : 140,
    format: typeof opts.format === "function" ? opts.format : defaultFormat,
  };
  const PAD = 8, GAP = 6;

  const svgEl = svg("svg", { class: "viz-bars-svg", viewBox: `0 0 ${state.w} ${state.h}`, preserveAspectRatio: "none" });
  const barG = svg("g", { class: "viz-bars-g" });
  svgEl.appendChild(barG);
  const root = html("figure.viz.viz-bars", { role: "img" }, svgEl);

  let rects = [];
  function build() {
    while (barG.firstChild) barG.removeChild(barG.firstChild);
    rects = state.items.map((it, i) => {
      const tv = toneVar(it.tone || TONE_CYCLE[i % TONE_CYCLE.length]);
      const gid = uid("br-grad");
      barG.appendChild(svg("defs", null,
        svg("linearGradient", { id: gid, x1: "0%", y1: "0%", x2: "0%", y2: "100%" },
          svg("stop", { offset: "0%", "stop-color": tv, "stop-opacity": "1" }),
          svg("stop", { offset: "100%", "stop-color": tv, "stop-opacity": "0.6" }))));
      const r = svg("rect", { class: "viz-bar", rx: 3, fill: `url(#${gid})` });
      r.style.setProperty("--viz-tone", tv);
      barG.appendChild(r);
      return r;
    });
  }

  const maxV = () => Math.max(1, ...state.items.map((it) => Math.max(0, it.value)));

  const draw = (values, grow = 1) => {
    const m = maxV();
    const n = values.length || 1;
    const innerW = state.w - PAD * 2;
    const innerH = state.h - PAD * 2;
    const bw = (innerW - GAP * (n - 1)) / n;
    rects.forEach((r, i) => {
      const v = Math.max(0, values[i] || 0);
      const bh = (v / m) * innerH * grow;
      const x = PAD + i * (bw + GAP);
      r.setAttribute("x", x.toFixed(2));
      r.setAttribute("width", Math.max(1, bw).toFixed(2));
      r.setAttribute("y", (PAD + innerH - bh).toFixed(2));
      r.setAttribute("height", Math.max(0, bh).toFixed(2));
    });
  };

  const aria = () => {
    if (!state.items.length) { root.setAttribute("aria-label", "Bar chart: no data."); return; }
    const parts = state.items.map((it) => `${it.label || "bar"} ${state.format(it.value)}`);
    root.setAttribute("aria-label", `Bar chart: ${parts.join(", ")}.`);
  };

  build();
  aria();
  const valsOf = () => state.items.map((it) => Math.max(0, it.value));
  let stop = null;
  draw(valsOf(), 0);
  requestAnimationFrame(() => { stop && stop(); const v = valsOf(); stop = tween(620, (t) => draw(v, t), () => draw(v, 1)); });

  root.update = (next) => {
    const from = valsOf();
    state.items = normBars(next, { tones: state.items.map((it) => it.tone), labels: state.items.map((it) => it.label) });
    if (rects.length !== state.items.length) build();
    const to = valsOf();
    aria();
    stop && stop();
    stop = tween(440, (t) => draw(lerpArr(from, to, t), 1), () => draw(to, 1));
    return root;
  };
  root.destroy = () => stop && stop();
  return root;
}

function normLines(series, opts = {}) {
  if (!Array.isArray(series)) return [];
  const tones = opts.tones || [], labels = opts.labels || [];
  // single flat numeric array → one series
  if (series.length && typeof series[0] === "number") {
    return [{ label: labels[0] || "", tone: tones[0] || TONE_CYCLE[0], data: cleanNums(series) }];
  }
  return series.map((s, i) => {
    if (s && typeof s === "object" && !Array.isArray(s)) {
      return { label: s.label || labels[i] || "", tone: s.tone || tones[i] || TONE_CYCLE[i % TONE_CYCLE.length], data: cleanNums(s.data || []) };
    }
    return { label: labels[i] || "", tone: tones[i] || TONE_CYCLE[i % TONE_CYCLE.length], data: cleanNums(s) };
  });
}

function normBars(data, opts = {}) {
  if (!Array.isArray(data)) return [];
  const tones = opts.tones || [], labels = opts.labels || [];
  return data.map((d, i) => {
    if (d && typeof d === "object") return { label: d.label || labels[i] || "", value: isNum(d.value) ? d.value : 0, tone: d.tone || tones[i] };
    return { label: labels[i] || "", value: isNum(d) ? d : 0, tone: tones[i] };
  });
}
