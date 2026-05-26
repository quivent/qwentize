// viz/gauge.js — radial arc gauge. Gold arc + soft glow, big tabular value.
// gauge({value,min=0,max=100,label,unit,tone='gold',format})
import { svg, html, toneVar, clamp, isNum, uid, arcPath, tween, lerp, defaultFormat } from "./util.js";

const W = 200, H = 150;            // viewBox; the SVG scales responsively to container
const CX = 100, CY = 118;          // arc center near the bottom
const R = 84;                      // arc radius
const SWEEP = 250;                 // total arc sweep in degrees
const START = -(SWEEP / 2);        // symmetric around vertical (top)
const END = SWEEP / 2;

export function gauge(opts = {}) {
  const state = {
    value: isNum(opts.value) ? opts.value : NaN,
    min: isNum(opts.min) ? opts.min : 0,
    max: isNum(opts.max) ? opts.max : 100,
    label: opts.label || "",
    unit: opts.unit || "",
    tone: opts.tone || "gold",
    format: typeof opts.format === "function" ? opts.format : defaultFormat,
  };

  const gid = uid("g-grad");
  const glowId = uid("g-glow");

  // angle for a given value
  const frac = () => {
    if (!isNum(state.value)) return 0;
    const span = state.max - state.min || 1;
    return clamp((state.value - state.min) / span, 0, 1);
  };
  const angleFor = (f) => START + (END - START) * f;

  const trackPath = arcPath(CX, CY, R, START, END);

  const defs = svg("defs", null,
    svg("linearGradient", { id: gid, x1: "0%", y1: "0%", x2: "100%", y2: "100%" },
      svg("stop", { offset: "0%", "stop-color": "var(--gold-bright)" }),
      svg("stop", { offset: "55%", "stop-color": "var(--gold)" }),
      svg("stop", { offset: "100%", "stop-color": "var(--gold-deep)" }),
    ),
    svg("filter", { id: glowId, x: "-40%", y: "-40%", width: "180%", height: "180%" },
      svg("feGaussianBlur", { stdDeviation: "3.2", result: "b" }),
      svg("feMerge", null,
        svg("feMergeNode", { in: "b" }),
        svg("feMergeNode", { in: "SourceGraphic" }),
      ),
    ),
  );

  const track = svg("path", { class: "viz-gauge-track", d: trackPath });
  // ticks for a sense of instrument precision
  const ticks = svg("g", { class: "viz-gauge-ticks" });
  for (let i = 0; i <= 10; i++) {
    const a = (angleFor(i / 10) - 90) * Math.PI / 180;
    const r1 = R + 5, r2 = R + (i % 5 === 0 ? 11 : 8);
    ticks.appendChild(svg("line", {
      x1: (CX + r1 * Math.cos(a)).toFixed(2), y1: (CY + r1 * Math.sin(a)).toFixed(2),
      x2: (CX + r2 * Math.cos(a)).toFixed(2), y2: (CY + r2 * Math.sin(a)).toFixed(2),
      class: i % 5 === 0 ? "viz-gauge-tick viz-gauge-tick--major" : "viz-gauge-tick",
    }));
  }

  const arc = svg("path", {
    class: "viz-gauge-arc", d: trackPath,
    stroke: `url(#${gid})`, filter: `url(#${glowId})`,
  });
  // stroke-dash trick for draw-in + value mapping
  const dashHost = arc;

  // needle tip dot riding the arc end
  const tip = svg("circle", { class: "viz-gauge-tip", r: 4.5, cx: CX, cy: CY - R });

  const svgEl = svg("svg", {
    class: "viz-gauge-svg", viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "xMidYMid meet",
  }, defs, track, ticks, arc, tip);
  svgEl.style.setProperty("--viz-tone", toneVar(state.tone));

  // value readout (HTML for crisp tabular numerals)
  const valEl = html("span.viz-gauge-value.tnum", { text: "—" });
  const unitEl = html("span.viz-gauge-unit", { text: state.unit });
  const labelEl = html("span.viz-gauge-label", { text: state.label });
  const readout = html("div.viz-gauge-readout", null,
    html("div.viz-gauge-valrow", null, valEl, state.unit ? unitEl : null),
    state.label ? labelEl : null,
  );

  const root = html("figure.viz.viz-gauge", { role: "img" }, svgEl, readout);

  // measure arc length once for the dash math (fallback if not laid out yet)
  let arcLen = 0;
  const measure = () => {
    try { arcLen = dashHost.getTotalLength(); } catch { arcLen = (SWEEP / 360) * 2 * Math.PI * R; }
    if (!arcLen) arcLen = (SWEEP / 360) * 2 * Math.PI * R;
  };

  let stop = null;
  const render = (f, shownValue) => {
    if (!arcLen) measure();
    const visible = arcLen * f;
    dashHost.setAttribute("stroke-dasharray", `${visible} ${arcLen}`);
    const a = (angleFor(f) - 90) * Math.PI / 180;
    tip.setAttribute("cx", (CX + R * Math.cos(a)).toFixed(2));
    tip.setAttribute("cy", (CY + R * Math.sin(a)).toFixed(2));
    tip.style.opacity = isNum(state.value) ? "1" : "0";
    valEl.textContent = isNum(shownValue) ? state.format(shownValue) : "—";
  };

  const aria = () => {
    root.setAttribute("aria-label",
      `${state.label || "Gauge"}: ${isNum(state.value) ? state.format(state.value) : "no data"}${state.unit ? " " + state.unit : ""}, range ${state.format(state.min)} to ${state.format(state.max)}.`);
  };

  const animateTo = (fromF, fromV, toF, toV) => {
    stop && stop();
    stop = tween(700, (t) => render(lerp(fromF, toF, t), lerp(fromV, toV, t)));
  };

  // initial paint after attach (so getTotalLength works); also draw-in
  requestAnimationFrame(() => {
    measure();
    const tf = frac();
    animateTo(0, state.min, tf, isNum(state.value) ? state.value : state.min);
    aria();
  });
  // immediate non-animated paint so it's never blank pre-rAF
  render(0, state.min);
  aria();

  root.update = (next = {}) => {
    const prevF = frac();
    const prevV = isNum(state.value) ? state.value : state.min;
    if ("value" in next) state.value = isNum(next.value) ? next.value : NaN;
    if (isNum(next.min)) state.min = next.min;
    if (isNum(next.max)) state.max = next.max;
    if ("label" in next) { state.label = next.label || ""; labelEl.textContent = state.label; }
    if ("unit" in next) { state.unit = next.unit || ""; unitEl.textContent = state.unit; }
    if (next.tone) { state.tone = next.tone; svgEl.style.setProperty("--viz-tone", toneVar(state.tone)); }
    animateTo(prevF, prevV, frac(), isNum(state.value) ? state.value : state.min);
    aria();
    return root;
  };
  root.destroy = () => stop && stop();
  return root;
}
