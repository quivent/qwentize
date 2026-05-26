// viz/ring.js — donut/ring for composition (quant mix, cost breakdown).
// ring({segments:[{label,value,tone}], center, format, gap})
//   center: {value,label} override for the middle slot; defaults to sum + "total".
import {
  svg, html, toneVar, TONE_CYCLE, isNum, uid, annularPath, tween, lerpArr, defaultFormat,
} from "./util.js";

const SIZE = 160, CX = 80, CY = 80;
const R_OUTER = 70, R_INNER = 48;
const GAP_DEG = 2; // small gold-leaf gap between segments

export function ring(opts = {}) {
  const state = {
    segments: normalizeSegs(opts.segments),
    format: typeof opts.format === "function" ? opts.format : defaultFormat,
    gap: isNum(opts.gap) ? opts.gap : GAP_DEG,
    centerOverride: opts.center || null,
  };

  const defs = svg("defs", null);
  const segG = svg("g", { class: "viz-ring-segs" });
  const svgEl = svg("svg", {
    class: "viz-ring-svg", viewBox: `0 0 ${SIZE} ${SIZE}`,
    preserveAspectRatio: "xMidYMid meet",
  }, defs, segG);

  // center slot (HTML overlay for crisp tabular text)
  const centerVal = html("span.viz-ring-center-value.tnum", { text: "—" });
  const centerLabel = html("span.viz-ring-center-label", { text: "" });
  const center = html("div.viz-ring-center", null, centerVal, centerLabel);

  const ringWrap = html("div.viz-ring-wrap", null, svgEl, center);
  const legend = html("ul.viz-ring-legend", null);
  const root = html("figure.viz.viz-ring", { role: "img" }, ringWrap, legend);

  const total = () => state.segments.reduce((a, s) => a + Math.max(0, s.value), 0);

  // build the per-segment paths + gradients (geometry filled on draw)
  let arcs = [];
  function build() {
    while (defs.firstChild) defs.removeChild(defs.firstChild);
    while (segG.firstChild) segG.removeChild(segG.firstChild);
    while (legend.firstChild) legend.removeChild(legend.firstChild);
    arcs = state.segments.map((s, i) => {
      const tone = s.tone || TONE_CYCLE[i % TONE_CYCLE.length];
      const tv = toneVar(tone);
      const gid = uid("rg-grad");
      defs.appendChild(
        svg("linearGradient", { id: gid, x1: "0%", y1: "0%", x2: "100%", y2: "100%" },
          svg("stop", { offset: "0%", "stop-color": tv, "stop-opacity": "1" }),
          svg("stop", { offset: "100%", "stop-color": tv, "stop-opacity": "0.72" }),
        ),
      );
      const path = svg("path", { class: "viz-ring-seg", fill: `url(#${gid})` });
      path.style.setProperty("--viz-tone", tv);
      segG.appendChild(path);

      // legend row
      legend.appendChild(
        html("li.viz-ring-legend-row", null,
          html("span.viz-ring-swatch", { style: { background: tv } }),
          html("span.viz-ring-legend-label", { text: s.label || `Segment ${i + 1}` }),
          html("span.viz-ring-legend-val.tnum", { text: state.format(s.value) }),
        ),
      );
      return { path, tone, seg: s };
    });
  }

  // draw segments at a given fraction `grow` (0..1) of their true sweep
  const draw = (values, grow = 1) => {
    const sum = values.reduce((a, v) => a + Math.max(0, v), 0) || 1;
    const n = values.length;
    const totalGap = state.gap * n;
    const avail = 360 - totalGap;
    let angle = 0;
    arcs.forEach((arc, i) => {
      const frac = Math.max(0, values[i]) / sum;
      const sweep = frac * avail * grow;
      if (sweep <= 0.01) { arc.path.setAttribute("d", ""); }
      else arc.path.setAttribute("d", annularPath(CX, CY, R_OUTER, R_INNER, angle, angle + sweep));
      angle += sweep + state.gap * grow;
    });
  };

  const setCenter = () => {
    if (state.centerOverride) {
      centerVal.textContent = isNum(state.centerOverride.value) ? state.format(state.centerOverride.value) : (state.centerOverride.value || "—");
      centerLabel.textContent = state.centerOverride.label || "";
    } else {
      centerVal.textContent = state.format(total());
      centerLabel.textContent = "total";
    }
  };

  const aria = () => {
    const sum = total();
    if (!state.segments.length || sum <= 0) { root.setAttribute("aria-label", "Composition ring: no data."); return; }
    const parts = state.segments.map((s) => `${s.label || "segment"} ${((Math.max(0, s.value) / sum) * 100).toFixed(0)}%`);
    root.setAttribute("aria-label", `Composition ring, total ${state.format(sum)}: ${parts.join(", ")}.`);
  };

  build();
  setCenter();
  aria();

  let stop = null;
  const valsOf = () => state.segments.map((s) => Math.max(0, s.value));
  // draw-in: segments unfurl
  requestAnimationFrame(() => {
    stop && stop();
    const v = valsOf();
    stop = tween(720, (t) => draw(v, t), () => draw(v, 1));
  });
  draw(valsOf(), 0);

  root.update = (next = {}) => {
    const from = valsOf();
    if (next.segments) state.segments = normalizeSegs(next.segments);
    if (next.center !== undefined) state.centerOverride = next.center;
    const sameCount = arcs.length === state.segments.length;
    if (!sameCount) build();
    const to = valsOf();
    setCenter();
    aria();
    stop && stop();
    if (sameCount) {
      stop = tween(460, (t) => draw(lerpArr(from, to, t), 1), () => draw(to, 1));
    } else {
      stop = tween(560, (t) => draw(to, t), () => draw(to, 1));
    }
    return root;
  };
  root.destroy = () => stop && stop();
  return root;
}

function normalizeSegs(segs) {
  if (!Array.isArray(segs)) return [];
  return segs.map((s) => ({
    label: s && s.label != null ? s.label : "",
    value: s && isNum(s.value) ? s.value : 0,
    tone: s && s.tone,
  }));
}
