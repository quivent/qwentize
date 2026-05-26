// viz/util.js — shared internals for the Aurum data-art primitives (agent 4).
// SVG-first, dependency-free, offline. Token-driven via CSS classes; the few
// literal stops live in <linearGradient> defs and are derived from the palette.
//
// Everything here is private to js/viz/*. Public surface is viz/index.js.

export const SVGNS = "http://www.w3.org/2000/svg";

// ── tiny SVG hyperscript (mirrors core/dom.el but SVG-only & self-contained,
//    so viz never depends on app wiring) ──────────────────────────────────────
export function svg(tag, attrs, ...kids) {
  const n = document.createElementNS(SVGNS, tag);
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "text") n.textContent = v;
      else if (k === "class") n.setAttribute("class", v);
      else if (k === "style" && typeof v === "object") Object.assign(n.style, v);
      else n.setAttribute(k, v === true ? "" : String(v));
    }
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false || c === true) continue;
    n.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}

// HTML element (for value labels / center slots that want crisp text rendering)
export function html(tag, attrs, ...kids) {
  let tagName = "div";
  const classes = [];
  const m = String(tag).match(/^([a-zA-Z0-9-]+)?(.*)$/);
  if (m) {
    if (m[1]) tagName = m[1];
    if (m[2]) for (const c of m[2].split(".").filter(Boolean)) classes.push(c);
  }
  const n = document.createElement(tagName);
  for (const c of classes) n.classList.add(c);
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "text") n.textContent = v;
      else if (k === "class") for (const c of String(v).split(" ").filter(Boolean)) n.classList.add(c);
      else if (k === "style" && typeof v === "object") Object.assign(n.style, v);
      else n.setAttribute(k, v === true ? "" : String(v));
    }
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false || c === true) continue;
    n.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}

// ── tones → CSS variable names (palette is owned by tokens.css) ──────────────
const TONE_VARS = {
  gold: "--gold",
  goldBright: "--gold-bright",
  jade: "--jade",
  cyan: "--cyan",
  loss: "--loss",
  ink: "--ink",
  muted: "--ink-muted",
};
export function toneVar(tone) {
  return `var(${TONE_VARS[tone] || TONE_VARS.gold})`;
}
// A small ordered palette to auto-assign tones to series/segments when unset.
export const TONE_CYCLE = ["gold", "cyan", "jade", "loss", "goldBright", "muted"];

// ── number safety ────────────────────────────────────────────────────────────
export function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
export function isNum(v) { return typeof v === "number" && isFinite(v); }
// Filter a series to finite numbers, mapping bad points to a fallback (null=skip)
export function cleanNums(arr) {
  if (!Array.isArray(arr)) return [];
  return arr.map((v) => (isNum(v) ? v : 0));
}

// ── motion gate ──────────────────────────────────────────────────────────────
export function prefersReducedMotion() {
  return typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// unique id generator for gradient/clip defs so multiple instances never collide
let _uid = 0;
export function uid(prefix) { return `${prefix}-${(++_uid).toString(36)}-${Math.random().toString(36).slice(2, 6)}`; }

// ── geometry helpers ─────────────────────────────────────────────────────────
export function polar(cx, cy, r, angleDeg) {
  const a = (angleDeg - 90) * Math.PI / 180;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}
// SVG arc path between two angles (degrees, clockwise) on a circle.
export function arcPath(cx, cy, r, startAngle, endAngle) {
  const [sx, sy] = polar(cx, cy, r, endAngle);
  const [ex, ey] = polar(cx, cy, r, startAngle);
  const large = Math.abs(endAngle - startAngle) <= 180 ? 0 : 1;
  return `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${r} ${r} 0 ${large} 0 ${ex.toFixed(2)} ${ey.toFixed(2)}`;
}
// Annular (donut) segment path for ring charts.
export function annularPath(cx, cy, rOuter, rInner, startAngle, endAngle) {
  const [ox1, oy1] = polar(cx, cy, rOuter, endAngle);
  const [ox2, oy2] = polar(cx, cy, rOuter, startAngle);
  const [ix1, iy1] = polar(cx, cy, rInner, startAngle);
  const [ix2, iy2] = polar(cx, cy, rInner, endAngle);
  const large = Math.abs(endAngle - startAngle) <= 180 ? 0 : 1;
  return [
    `M ${ox1.toFixed(2)} ${oy1.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${large} 0 ${ox2.toFixed(2)} ${oy2.toFixed(2)}`,
    `L ${ix1.toFixed(2)} ${iy1.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${large} 1 ${ix2.toFixed(2)} ${iy2.toFixed(2)}`,
    "Z",
  ].join(" ");
}

// ── smooth path through points (Catmull-Rom → cubic Bézier) ──────────────────
// pts: [[x,y],...]. tension default 0.5 reads as silk without overshoot.
export function smoothPath(pts, tension = 0.5) {
  if (!pts.length) return "";
  if (pts.length < 3) return "M " + pts.map((p) => p.join(" ")).join(" L ");
  const d = [`M ${pts[0][0]} ${pts[0][1]}`];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const c1x = p1[0] + (p2[0] - p0[0]) / 6 * tension * 2;
    const c1y = p1[1] + (p2[1] - p0[1]) / 6 * tension * 2;
    const c2x = p2[0] - (p3[0] - p1[0]) / 6 * tension * 2;
    const c2y = p2[1] - (p3[1] - p1[1]) / 6 * tension * 2;
    d.push(`C ${c1x.toFixed(2)} ${c1y.toFixed(2)} ${c2x.toFixed(2)} ${c2y.toFixed(2)} ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`);
  }
  return d.join(" ");
}

// default number formatter (callers may inject their own ctx.fmt-compatible fn)
export function defaultFormat(n) {
  if (!isNum(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e12) return (n / 1e12).toFixed(1).replace(/\.0$/, "") + "T";
  if (abs >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  if (abs >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (abs >= 1e4) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  if (Number.isInteger(n)) return n.toLocaleString("en-US");
  return n.toFixed(abs < 1 ? 2 : 1);
}

// rAF-driven tween for .update() retargeting. Returns a stop() fn.
// onTick(t) receives eased progress 0..1; instant if reduced motion.
export function tween(durMs, onTick, onDone) {
  if (prefersReducedMotion() || durMs <= 0) {
    onTick(1);
    onDone && onDone();
    return () => {};
  }
  let raf = 0;
  const t0 = performance.now();
  const ease = (t) => 1 - Math.pow(1 - t, 3); // ease-out cubic, matches --ease-out feel
  const step = (now) => {
    const t = clamp((now - t0) / durMs, 0, 1);
    onTick(ease(t));
    if (t < 1) raf = requestAnimationFrame(step);
    else onDone && onDone();
  };
  raf = requestAnimationFrame(step);
  return () => cancelAnimationFrame(raf);
}

// numeric array interpolation for smooth retargeting between data sets
export function lerpArr(from, to, t) {
  const n = Math.max(from.length, to.length);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = from[i] == null ? (to[i] || 0) : from[i];
    const b = to[i] == null ? (from[i] || 0) : to[i];
    out[i] = a + (b - a) * t;
  }
  return out;
}
export function lerp(a, b, t) { return a + (b - a) * t; }
