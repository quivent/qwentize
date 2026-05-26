// viz/stream.js — streamgraph / stacked-area over time (token or cost flow).
// stream(series=[], {height,width,labels,tones,format,baseline})
//   series: array of series, each an array of y-values sharing the same x axis,
//           OR [{label,tone,data:[...]}]. baseline 'zero' (stacked) | 'wiggle'
//           (centered streamgraph). Defaults to a centered stream — that breathing
//           ribbon look.
import {
  svg, html, toneVar, TONE_CYCLE, cleanNums, smoothPath, uid, tween, lerpArr, isNum, clamp,
} from "./util.js";

export function stream(series = [], opts = {}) {
  const state = {
    series: normalize(series, opts),
    w: isNum(opts.width) ? opts.width : 320,
    h: isNum(opts.height) ? opts.height : 120,
    baseline: opts.baseline === "zero" ? "zero" : "wiggle",
  };
  const PADX = 4, PADY = 8;

  const svgEl = svg("svg", {
    class: "viz-stream-svg", viewBox: `0 0 ${state.w} ${state.h}`,
    preserveAspectRatio: "none",
  });
  const layer = svg("g", { class: "viz-stream-layer" });
  svgEl.appendChild(layer);
  const root = html("figure.viz.viz-stream", { role: "img" }, svgEl);

  // one <path> per series, plus a subtle gradient per tone
  const bands = state.series.map((s, i) => {
    const gid = uid("st-grad");
    svgEl.insertBefore(
      svg("defs", null,
        svg("linearGradient", { id: gid, x1: "0%", y1: "0%", x2: "0%", y2: "100%" },
          svg("stop", { offset: "0%", "stop-color": toneVar(s.tone), "stop-opacity": "0.85" }),
          svg("stop", { offset: "100%", "stop-color": toneVar(s.tone), "stop-opacity": "0.45" }),
        ),
      ),
      layer,
    );
    const p = svg("path", { class: "viz-stream-band", fill: `url(#${gid})`, stroke: toneVar(s.tone) });
    p.style.setProperty("--viz-tone", toneVar(s.tone));
    layer.appendChild(p);
    return p;
  });

  // stack layout → returns {tops:[[x,y]...], bottoms:[[x,y]...]} per series
  const layout = (seriesData) => {
    const m = seriesData.length;
    const n = m ? Math.max(...seriesData.map((d) => d.length)) : 0;
    if (!m || !n) return { bands: [], maxTotal: 0 };
    // column totals
    const totals = new Array(n).fill(0);
    for (let x = 0; x < n; x++) for (let s = 0; s < m; s++) totals[x] += seriesData[s][x] || 0;
    const maxTotal = Math.max(1, ...totals);
    const innerW = state.w - PADX * 2;
    const innerH = state.h - PADY * 2;
    const xAt = (x) => PADX + (n === 1 ? innerW / 2 : (x / (n - 1)) * innerW);
    // baseline offset per column (wiggle = centered, zero = bottom)
    const offset = new Array(n).fill(0);
    for (let x = 0; x < n; x++) {
      offset[x] = state.baseline === "wiggle" ? (maxTotal - totals[x]) / 2 : 0;
    }
    const yAt = (v) => PADY + innerH - (v / maxTotal) * innerH;
    const out = [];
    const acc = new Array(n).fill(0);
    for (let s = 0; s < m; s++) {
      const tops = [], bottoms = [];
      for (let x = 0; x < n; x++) {
        const base = offset[x] + acc[x];
        const top = base + (seriesData[s][x] || 0);
        bottoms.push([xAt(x), yAt(base)]);
        tops.push([xAt(x), yAt(top)]);
        acc[x] = top;
      }
      out.push({ tops, bottoms });
    }
    return { bands: out, maxTotal };
  };

  const bandPath = (b) => {
    if (!b.tops.length) return "";
    const top = smoothPath(b.tops);
    // reverse bottoms for closing
    const rev = b.bottoms.slice().reverse();
    const bottom = smoothPath(rev).replace(/^M/, "L");
    return `${top} ${bottom} Z`;
  };

  const draw = (seriesData) => {
    const { bands: layoutBands } = layout(seriesData);
    bands.forEach((p, i) => {
      p.setAttribute("d", layoutBands[i] ? bandPath(layoutBands[i]) : "");
    });
  };

  const dataOf = () => state.series.map((s) => s.data);

  const aria = () => {
    if (!state.series.length) { root.setAttribute("aria-label", "Streamgraph: no data."); return; }
    const parts = state.series.map((s) => {
      const sum = s.data.reduce((a, b) => a + b, 0);
      return `${s.label || "series"} totaling ${Math.round(sum).toLocaleString("en-US")}`;
    });
    root.setAttribute("aria-label", `Streamgraph of ${state.series.length} flows over ${state.series[0].data.length} steps: ${parts.join("; ")}.`);
  };

  // draw-in: grow vertically from the baseline
  let stop = null;
  const drawIn = () => {
    stop && stop();
    const target = dataOf();
    stop = tween(720, (t) => draw(target.map((d) => d.map((v) => v * t))), () => draw(target));
  };

  draw(dataOf());
  aria();
  requestAnimationFrame(drawIn);

  root.update = (next) => {
    const from = dataOf();
    const ns = normalize(next, { tones: state.series.map((s) => s.tone), labels: state.series.map((s) => s.label) });
    // keep band count stable where possible; if count changed, rebuild simply
    if (ns.length !== state.series.length) {
      // fall back: replace data on shared bands by clamping to existing count
    }
    state.series = ns.length ? ns : state.series.map((s, i) => ({ ...s, data: ns[i] ? ns[i].data : s.data }));
    const to = dataOf();
    // pad both to same shape for clean lerp
    const fromArr = state.series.map((_, i) => from[i] || []);
    aria();
    stop && stop();
    stop = tween(460, (t) => draw(to.map((d, i) => lerpArr(fromArr[i] || [], d, t))), () => draw(to));
    return root;
  };
  root.destroy = () => stop && stop();
  return root;
}

function normalize(series, opts = {}) {
  if (!Array.isArray(series)) return [];
  const tones = opts.tones || [];
  const labels = opts.labels || [];
  return series.map((s, i) => {
    if (s && typeof s === "object" && !Array.isArray(s)) {
      return { label: s.label || labels[i] || "", tone: s.tone || tones[i] || TONE_CYCLE[i % TONE_CYCLE.length], data: cleanNums(s.data || []) };
    }
    return { label: labels[i] || "", tone: tones[i] || TONE_CYCLE[i % TONE_CYCLE.length], data: cleanNums(s) };
  }).filter((s) => s.data.length);
}
