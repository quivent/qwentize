// crest.js — qwentize heraldic identity (agent 3).
// Owns: the QWENTIZE wealth crest + the "qwentize" wordmark. Also owns
// assets/icons.svg (the icon sprite) and assets/favicon.svg.
//
// ─────────────────────────────────────────────────────────────────────────────
// CANONICAL ICON ID LIST — what exists in assets/icons.svg (referenced via
// ctx.icon('<name>') → assets/icons.svg#i-<name>). If you need a glyph not in
// this list, ask agent 3 to add it; do NOT reference a missing id (it renders
// a neutral gold dot fallback and looks broken).
//
//   chat  arrow  coin  vault  ledger  gauge  flow  anvil  spark  eye  info
//   check  warn  search  close  plus  copy  stop  refresh  send  settings
//   model  health  bolt  trend-up  trend-down  gpu  clock  layers  branch
//   download  upload  key  sparkles  crown  scales  ingot
//
// Style contract: stroke-based, viewBox 0 0 24 24, stroke-width 1.6,
// currentColor, round caps/joins, geometric.
// ─────────────────────────────────────────────────────────────────────────────

const SVG = "http://www.w3.org/2000/svg";

// monotonic suffix so multiple crests/wordmarks on one page don't share
// gradient ids (which would break fills across <defs>).
let _uid = 0;
function uid(prefix) {
  _uid += 1;
  return prefix + "-" + _uid;
}

function svgEl(name, attrs) {
  const node = document.createElementNS(SVG, name);
  if (attrs) {
    for (const k in attrs) {
      if (attrs[k] == null) continue;
      node.setAttribute(k, attrs[k]);
    }
  }
  return node;
}

function prefersReducedMotion() {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return true;
  }
}

// Aurum gold gradient (135deg molten gold). Returns a <linearGradient> with the
// given id, mirroring --grad-aurum from tokens.css.
function goldGradient(id) {
  const grad = svgEl("linearGradient", {
    id,
    x1: "0",
    y1: "0",
    x2: "1",
    y2: "1",
  });
  const stops = [
    ["0", "var(--gold-bright, #F6DF9A)"],
    ["0.45", "var(--gold, #D9B45A)"],
    ["1", "var(--gold-deep, #A6802F)"],
  ];
  for (const [off, col] of stops) {
    grad.appendChild(svgEl("stop", { offset: off, "stop-color": col }));
  }
  return grad;
}

// A faint inner sheen used to give the ingot dimension.
function sheenGradient(id) {
  const grad = svgEl("linearGradient", {
    id,
    x1: "0",
    y1: "0",
    x2: "0",
    y2: "1",
  });
  grad.appendChild(svgEl("stop", { offset: "0", "stop-color": "var(--gold-bright, #F6DF9A)", "stop-opacity": "0.9" }));
  grad.appendChild(svgEl("stop", { offset: "1", "stop-color": "var(--gold-deep, #A6802F)", "stop-opacity": "0.55" }));
  return grad;
}

/**
 * crest(opts) — small heraldic QWENTIZE wealth crest.
 * A gold ingot (the asset / wealth) crowned by a Q-monogram ring whose tail
 * extends into the speculative quiver-arrow (»———→ : "fire ahead, verify
 * behind"). Restrained, geometric, molten gold on transparent.
 *
 * opts:
 *   size   {number}  px square (default 40)
 *   title  {string}  accessible label (default "qwentize")
 *   shimmer{boolean} allow subtle shimmer (still gated by reduced-motion; default true)
 * returns: SVGElement (class .fx-crest)
 */
export function crest(opts = {}) {
  const size = opts.size || 40;
  const title = opts.title || "qwentize";
  const allowShimmer = opts.shimmer !== false;

  const gid = uid("crest-gold");
  const sid = uid("crest-sheen");

  const svg = svgEl("svg", {
    class: "fx-crest",
    viewBox: "0 0 48 48",
    width: size,
    height: size,
    fill: "none",
    role: "img",
    "aria-label": title,
  });

  const defs = svgEl("defs");
  defs.appendChild(goldGradient(gid));
  defs.appendChild(sheenGradient(sid));
  svg.appendChild(defs);

  // ── Heraldic disc backdrop (obsidian seal with a hairline gold rim) ──
  svg.appendChild(svgEl("circle", {
    cx: "24", cy: "24", r: "22",
    fill: "var(--bg-surface, #111319)",
  }));
  svg.appendChild(svgEl("circle", {
    cx: "24", cy: "24", r: "21.25",
    fill: "none",
    stroke: "url(#" + gid + ")",
    "stroke-width": "1",
    "stroke-opacity": "0.35",
  }));

  // ── The Q-monogram ring (the wealth seal) ──
  const ring = svgEl("circle", {
    cx: "24", cy: "21", r: "9.5",
    fill: "none",
    stroke: "url(#" + gid + ")",
    "stroke-width": "2.4",
  });
  svg.appendChild(ring);

  // ── Quiver-arrow tail of the Q (fire ahead »———→) ──
  // shaft leaving the lower-right of the ring
  svg.appendChild(svgEl("path", {
    d: "M27 27 L35 33",
    stroke: "url(#" + gid + ")",
    "stroke-width": "2.4",
    "stroke-linecap": "round",
  }));
  // arrowhead
  svg.appendChild(svgEl("path", {
    d: "M31.6 32.6 L35.6 33.6 L34.6 29.6",
    fill: "none",
    stroke: "url(#" + gid + ")",
    "stroke-width": "2.4",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  }));
  // the "verify behind" double-chevron, set just inside the ring
  svg.appendChild(svgEl("path", {
    d: "M20.5 19 L23 21.5 L20.5 24 M17 19 L19.5 21.5 L17 24",
    fill: "none",
    stroke: "url(#" + gid + ")",
    "stroke-width": "1.4",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "stroke-opacity": "0.85",
  }));

  // ── The ingot base (the asset that backs the seal) ──
  const ingot = svgEl("g", { class: "fx-crest-ingot" });
  ingot.appendChild(svgEl("path", {
    d: "M16 35.5 H32 L35 42 H13 Z",
    fill: "url(#" + sid + ")",
    stroke: "url(#" + gid + ")",
    "stroke-width": "1.4",
    "stroke-linejoin": "round",
  }));
  ingot.appendChild(svgEl("path", {
    d: "M19 35.5 L18 42 M29 35.5 L30 42",
    stroke: "var(--gold-ember, #6E531A)",
    "stroke-width": "0.9",
    "stroke-linecap": "round",
    "stroke-opacity": "0.7",
  }));
  svg.appendChild(ingot);

  // ── Optional shimmer band (gated by reduced-motion) ──
  if (allowShimmer && !prefersReducedMotion()) {
    const shimmer = svgEl("rect", {
      class: "fx-crest-shimmer",
      x: "-12", y: "0", width: "12", height: "48",
      fill: "var(--gold-bright, #F6DF9A)",
      opacity: "0.0",
    });
    // clip to the disc so the band sweeps only across the seal
    const clipId = uid("crest-clip");
    const clip = svgEl("clipPath", { id: clipId });
    clip.appendChild(svgEl("circle", { cx: "24", cy: "24", r: "22" }));
    defs.appendChild(clip);
    const sweep = svgEl("g", { "clip-path": "url(#" + clipId + ")" });
    sweep.appendChild(shimmer);
    svg.appendChild(sweep);
  }

  return svg;
}

/**
 * wordmark(opts) — the "qwentize" wordmark in the display serif with a subtle
 * gold gradient fill. Rendered as a single-line element using CSS
 * background-clip:text so it inherits crisp system serif metrics (no embedded
 * fonts) while filling with --grad-aurum.
 *
 * opts:
 *   size   {number}  font-size in px (default 28)
 *   text   {string}  override text (default "qwentize")
 *   tag    {string}  element tag (default "span")
 *   withMark{boolean}lead with a small crest glyph (default false)
 * returns: HTMLElement (class .fx-wordmark)
 */
export function wordmark(opts = {}) {
  const size = opts.size || 28;
  const text = opts.text || "qwentize";

  const root = document.createElement(opts.withMark ? "span" : (opts.tag || "span"));
  root.className = "fx-wordmark";
  root.setAttribute("aria-label", text);
  root.style.setProperty("--wm-size", size + "px");

  if (opts.withMark) {
    const mark = crest({ size: Math.round(size * 1.05), shimmer: false });
    mark.classList.add("fx-wordmark-mark");
    root.appendChild(mark);
  }

  const word = document.createElement(opts.tag || "span");
  word.className = "fx-wordmark-text";
  word.textContent = text;
  // aria handled on root; the text node is decorative duplicate of the label
  word.setAttribute("aria-hidden", opts.withMark ? "false" : "true");
  root.appendChild(word);

  return root;
}

export default { crest, wordmark };
