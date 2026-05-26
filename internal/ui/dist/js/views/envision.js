// views/envision.js — "Vision": a latent-space studio for ENVISIONING new
// visual models. There is no image backend and we are strictly offline, so every
// "envisioned output" is procedural abstract art authored in code (Canvas/SVG):
// gold-flecked gradients, domain-warped flow fields, particle constellations.
//
// Same prompt → same coherent set (deterministic hash seed). A 2D latent map lets
// you drag a crosshair to interpolate between style points and watch a large
// focused preview re-render in real time. A gold lineage graph lets you fork any
// envisioned tile into a new variant node.
//
// Everything here is clearly DEMO / ENVISIONED — we are imagining models, not
// running them. Performance: tiles render once to capped offscreen-sized canvases;
// the focus preview throttles to animation frames; the only continuous animation
// is a gentle shimmer that pauses on hidden tab / reduced-motion.
//
// Owns ONLY this file and css/envision.css. Vanilla, no deps, offline, ZERO net.
// Export shape is frozen:
// { id:'envision', title:'Vision', icon:'eye', nav:true, order:9, async mount(root, ctx){...} }

// ── Deterministic PRNG / hashing ─────────────────────────────────────────────
// A small, fast string hash (FNV-1a-ish) → 32-bit seed, then mulberry32 for a
// repeatable stream. Same prompt → same numbers → same art.
function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── Style genome ─────────────────────────────────────────────────────────────
// A "model/style" is a small parameter vector. A prompt seeds a base genome; the
// set tiles are siblings (jittered around the base); the latent map interpolates
// between corner genomes; forking nudges a genome. Every render reads ONLY these
// numbers, so interpolation is smooth and deterministic.
//
// fields:
//   hueA/hueB  : 0..1 colour anchors (mapped into the Aurum-leaning palette)
//   warp       : 0..1 domain-warp intensity (turbulent vs calm)
//   flow       : 0..1 flow-field vs radial-bloom balance
//   density    : 0..1 particle/constellation density
//   grain      : 0..1 gold-fleck amount
//   bands      : 0..1 contour banding strength
//   tilt       : 0..1 gradient tilt / rotation
//   glow       : 0..1 bloom radius
const GENOME_KEYS = ["hueA", "hueB", "warp", "flow", "density", "grain", "bands", "tilt", "glow"];

function genomeFromSeed(seed) {
  const rnd = mulberry32(seed);
  const g = {};
  for (const k of GENOME_KEYS) g[k] = rnd();
  // bias toward luxurious: keep grain & glow lively, warp moderate
  g.grain = 0.35 + g.grain * 0.55;
  g.glow = 0.3 + g.glow * 0.6;
  g.warp = 0.2 + g.warp * 0.6;
  return g;
}

function jitterGenome(base, seed, amount) {
  const rnd = mulberry32(seed);
  const g = {};
  for (const k of GENOME_KEYS) {
    let v = base[k] + (rnd() - 0.5) * 2 * amount;
    v = v < 0 ? -v : v > 1 ? 2 - v : v; // reflect into [0,1]
    g[k] = Math.max(0, Math.min(1, v));
  }
  return g;
}

function lerp(a, b, t) { return a + (b - a) * t; }

function lerpGenome(a, b, t) {
  const g = {};
  for (const k of GENOME_KEYS) g[k] = lerp(a[k], b[k], t);
  return g;
}

// Bilinear blend of four corner genomes by (u,v) in [0,1] — the latent map.
function blend4(c00, c10, c01, c11, u, v) {
  return lerpGenome(lerpGenome(c00, c10, u), lerpGenome(c01, c11, u), v);
}

// ── Palette ──────────────────────────────────────────────────────────────────
// Aurum-leaning. We bias hues toward gold/amber but allow cool (cyan) and jade
// excursions so a "style" can feel distinct while staying in the family.
function readPalette() {
  const css = getComputedStyle(document.documentElement);
  const pick = (name, fb) => (css.getPropertyValue(name) || fb).trim();
  return {
    void: pick("--bg-void", "#07080B"),
    abyss: pick("--bg-abyss", "#0A0B10"),
    inset: pick("--bg-inset", "#0D0E13"),
    gold: pick("--gold", "#D9B45A"),
    goldBright: pick("--gold-bright", "#F6DF9A"),
    goldDeep: pick("--gold-deep", "#A6802F"),
    ember: pick("--gold-ember", "#6E531A"),
    cyan: pick("--cyan", "#41E0D0"),
    jade: pick("--jade", "#4ADE80"),
    ink: pick("--ink-faint", "#635F58"),
  };
}

// Map a genome hue (0..1) onto a curated stop in the family.
function hueColor(P, h) {
  // 0..0.55 gold range, 0.55..0.8 ember→deep, 0.8..1 cool accent
  if (h < 0.45) return mix(P.goldBright, P.gold, h / 0.45);
  if (h < 0.7) return mix(P.gold, P.goldDeep, (h - 0.45) / 0.25);
  if (h < 0.85) return mix(P.goldDeep, P.cyan, (h - 0.7) / 0.15);
  return mix(P.cyan, P.jade, (h - 0.85) / 0.15);
}

function hex2rgb(hex) {
  const s = hex.replace("#", "");
  const n = s.length === 3
    ? s.split("").map((c) => c + c).join("")
    : s;
  const i = parseInt(n, 16);
  return [(i >> 16) & 255, (i >> 8) & 255, i & 255];
}
function rgb2css(r, g, b, a) {
  return a == null ? `rgb(${r | 0},${g | 0},${b | 0})` : `rgba(${r | 0},${g | 0},${b | 0},${a})`;
}
function mix(h1, h2, t) {
  const a = hex2rgb(h1), b = hex2rgb(h2);
  return rgb2css(lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t));
}
function withAlpha(hex, a) {
  const [r, g, b] = hex2rgb(hex);
  return rgb2css(r, g, b, a);
}

// ── Value-noise field (deterministic, cheap) ─────────────────────────────────
// A tiny gradient/value noise so flow fields and domain warps are smooth and
// repeatable without any dependency. Lattice seeded per-genome.
function makeNoise(seed) {
  const rnd = mulberry32(seed ^ 0x9e3779b9);
  const N = 256;
  const grad = new Float32Array(N * 2);
  const perm = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const a = rnd() * Math.PI * 2;
    grad[i * 2] = Math.cos(a);
    grad[i * 2 + 1] = Math.sin(a);
    perm[i] = i;
  }
  for (let i = N - 1; i > 0; i--) {
    const j = (rnd() * (i + 1)) | 0;
    const t = perm[i]; perm[i] = perm[j]; perm[j] = t;
  }
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  const hash = (x, y) => perm[(perm[x & 255] + y) & 255];
  return function noise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = fade(xf), v = fade(yf);
    const dot = (gx, gy, dx, dy) => grad[hash(gx, gy) * 2] * dx + grad[hash(gx, gy) * 2 + 1] * dy;
    const n00 = dot(xi, yi, xf, yf);
    const n10 = dot(xi + 1, yi, xf - 1, yf);
    const n01 = dot(xi, yi + 1, xf, yf - 1);
    const n11 = dot(xi + 1, yi + 1, xf - 1, yf - 1);
    const nx0 = lerp(n00, n10, u);
    const nx1 = lerp(n01, n11, u);
    return lerp(nx0, nx1, v); // ~[-1,1]
  };
}

// ── The renderer ──────────────────────────────────────────────────────────────
// Paint one genome into a 2D context sized (w,h) in CSS px. Layered:
//  1) warped radial/linear base gradient
//  2) domain-warped contour bands (the "data-art breathing")
//  3) flow-field streaks
//  4) particle constellation
//  5) gold-fleck grain
// Deterministic from (genome.seedNoise). Pure draw — no animation here.
function paintGenome(c2d, w, h, P, g, seedNoise) {
  const noise = makeNoise(seedNoise);
  const cA = hueColor(P, g.hueA);
  const cB = hueColor(P, g.hueB);

  // 1) base
  c2d.fillStyle = P.void;
  c2d.fillRect(0, 0, w, h);
  const ang = g.tilt * Math.PI * 2;
  const cx = w * (0.5 + Math.cos(ang) * 0.18);
  const cy = h * (0.5 + Math.sin(ang) * 0.18);
  const rad = c2d.createRadialGradient(cx, cy, 0, cx, cy, Math.hypot(w, h) * (0.6 + g.glow * 0.35));
  rad.addColorStop(0, withAlpha(cA, 0.85));
  rad.addColorStop(0.5, withAlpha(cB, 0.5));
  rad.addColorStop(1, withAlpha(P.void, 0.95));
  c2d.fillStyle = rad;
  c2d.fillRect(0, 0, w, h);

  // 2) domain-warped contour bands
  const bandCount = Math.round(3 + g.bands * 9);
  const warpAmp = 0.05 + g.warp * 0.22;
  const freq = 2.2 + g.warp * 3.5;
  c2d.save();
  c2d.globalCompositeOperation = "lighter";
  for (let bi = 0; bi < bandCount; bi++) {
    const t = bi / bandCount;
    const col = mix(cA, cB, t);
    c2d.beginPath();
    const step = Math.max(4, Math.round(w / 90));
    for (let px = 0; px <= w; px += step) {
      const nx = px / w;
      // domain warp: sample noise, offset the y-coord by a second noise field
      const wx = nx * freq + t * 1.7;
      const warp = noise(wx, t * 4 + 11) * warpAmp;
      const base = (t + warp) * h;
      const ripple = noise(wx * 1.8 + 5, t * 6) * h * warpAmp * 0.6;
      const py = base + ripple;
      if (px === 0) c2d.moveTo(px, py); else c2d.lineTo(px, py);
    }
    c2d.strokeStyle = withAlpha(col, 0.10 + g.bands * 0.14);
    c2d.lineWidth = 1 + g.glow * 1.5;
    c2d.stroke();
  }
  c2d.restore();

  // 3) flow-field streaks — short tracers following the noise gradient
  const streaks = Math.round(lerp(18, 120, g.flow) * (0.5 + g.density * 0.5));
  c2d.save();
  c2d.globalCompositeOperation = "lighter";
  c2d.lineWidth = 1;
  const rnd = mulberry32(seedNoise ^ 0x1234567);
  for (let s = 0; s < streaks; s++) {
    let x = rnd() * w, y = rnd() * h;
    const col = mix(cA, P.goldBright, rnd());
    c2d.strokeStyle = withAlpha(col, 0.05 + g.flow * 0.10);
    c2d.beginPath();
    c2d.moveTo(x, y);
    const segs = 6 + Math.round(g.flow * 14);
    for (let k = 0; k < segs; k++) {
      const a = noise(x / w * freq * 1.3, y / h * freq * 1.3) * Math.PI * 2;
      x += Math.cos(a) * 6;
      y += Math.sin(a) * 6;
      if (x < 0 || x > w || y < 0 || y > h) break;
      c2d.lineTo(x, y);
    }
    c2d.stroke();
  }
  c2d.restore();

  // 4) particle constellation — bright nodes, faint links between near pairs
  const pCount = Math.round(lerp(8, 46, g.density));
  const pts = [];
  const prnd = mulberry32(seedNoise ^ 0x55aa55aa);
  for (let i = 0; i < pCount; i++) pts.push([prnd() * w, prnd() * h, 0.6 + prnd() * 2.4]);
  c2d.save();
  c2d.strokeStyle = withAlpha(P.goldBright, 0.06);
  c2d.lineWidth = 0.6;
  const linkDist = Math.min(w, h) * (0.16 + g.density * 0.12);
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const dx = pts[i][0] - pts[j][0], dy = pts[i][1] - pts[j][1];
      const d = Math.hypot(dx, dy);
      if (d < linkDist) {
        c2d.globalAlpha = (1 - d / linkDist) * 0.4;
        c2d.beginPath();
        c2d.moveTo(pts[i][0], pts[i][1]);
        c2d.lineTo(pts[j][0], pts[j][1]);
        c2d.stroke();
      }
    }
  }
  c2d.globalAlpha = 1;
  c2d.globalCompositeOperation = "lighter";
  for (const [px, py, pr] of pts) {
    const halo = c2d.createRadialGradient(px, py, 0, px, py, pr * 5 * (0.6 + g.glow));
    halo.addColorStop(0, withAlpha(P.goldBright, 0.9));
    halo.addColorStop(1, withAlpha(P.goldBright, 0));
    c2d.fillStyle = halo;
    c2d.beginPath();
    c2d.arc(px, py, pr * 5 * (0.6 + g.glow), 0, Math.PI * 2);
    c2d.fill();
  }
  c2d.restore();

  // 5) gold-fleck grain
  const flecks = Math.round(lerp(60, 520, g.grain));
  c2d.save();
  c2d.globalCompositeOperation = "lighter";
  const grnd = mulberry32(seedNoise ^ 0x0f0f0f0f);
  for (let i = 0; i < flecks; i++) {
    const x = grnd() * w, y = grnd() * h;
    const r = grnd() * 1.2 + 0.2;
    c2d.fillStyle = withAlpha(grnd() < 0.3 ? P.cyan : P.goldBright, 0.35 + grnd() * 0.4);
    c2d.fillRect(x, y, r, r);
  }
  c2d.restore();

  // subtle vignette for depth / "expensive" framing
  const vig = c2d.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.2, w / 2, h / 2, Math.hypot(w, h) * 0.6);
  vig.addColorStop(0, "rgba(0,0,0,0)");
  vig.addColorStop(1, withAlpha(P.void, 0.55));
  c2d.fillStyle = vig;
  c2d.fillRect(0, 0, w, h);
}

// Size caps so we never paint huge canvases (performance).
const MAX_DPR = 2;
const TILE_MAX = 320;   // CSS px cap for set tiles
const FOCUS_MAX = 560;  // CSS px cap for the focused preview

function fitCanvas(canvas, cssW, cssH, capW) {
  const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
  const w = Math.max(1, Math.min(capW, Math.floor(cssW)));
  const h = Math.max(1, Math.floor(cssH * (w / Math.max(1, cssW))));
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  const c2d = canvas.getContext("2d");
  c2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { c2d, w, h };
}

// ── Style descriptors (flavour text, deterministic) ──────────────────────────
const ADJ = ["Molten", "Obsidian", "Auric", "Liminal", "Gilded", "Nocturne", "Spectral", "Velvet", "Cinder", "Aether", "Lacquer", "Halcyon"];
const NOUN = ["Bloom", "Lattice", "Cascade", "Drift", "Reverie", "Foundry", "Mirage", "Atlas", "Ember", "Strata", "Vellum", "Eclipse"];
function styleName(seed) {
  const rnd = mulberry32(seed ^ 0xabcdef);
  return `${ADJ[(rnd() * ADJ.length) | 0]} ${NOUN[(rnd() * NOUN.length) | 0]}`;
}

export default {
  id: "envision",
  title: "Vision",
  icon: "eye",
  nav: true,
  order: 9,

  async mount(root, ctx) {
    const { el, icon, motion, toast } = ctx;
    const cleanups = [];
    const addCleanup = (fn) => { if (typeof fn === "function") cleanups.push(fn); };

    const P = readPalette();

    // ── state ────────────────────────────────────────────────────────────
    const state = {
      prompt: "molten gold cathedral of light, obsidian and aurora",
      baseSeed: 0,
      variant: 0,      // sibling counter (regenerate / vary seed)
      genomes: [],     // current set of tile genomes
      corners: null,   // four corner genomes for the latent map
      focus: null,     // current blended focus genome
      uv: { u: 0.5, v: 0.5 },
      lineage: [],     // {id,label,seed,parent,x,y,genome}
      nextNodeId: 1,
    };

    // ── header / prompt bar ──────────────────────────────────────────────
    const promptInput = el("input.v-envision__promptinput", {
      type: "text",
      value: state.prompt,
      placeholder: "Envision a visual model… e.g. molten gold cathedral, obsidian aurora",
      "aria-label": "Vision prompt",
      autocomplete: "off",
      spellcheck: "false",
    });
    const seedReadout = el("span.v-envision__seed.mono.tnum", { text: "" });
    const goBtn = el("button.btn.btn--gold.v-envision__go", { type: "button" },
      icon("sparkles", { size: 18 }), el("span", { text: "Envision" }));
    const varyBtn = el("button.btn.btn--ghost.v-envision__vary", { type: "button", title: "Vary seed — sibling outputs" },
      icon("refresh", { size: 18 }), el("span", { text: "Vary" }));

    const header = el("header.v-envision__header",
      el("div.v-envision__heading",
        el("h1.v-envision__title", { text: "Vision" }),
        el("p.v-envision__tagline.text-muted",
          { text: "Envisioning visual models. Every output below is generated procedurally in code." }),
      ),
      el("span.chip.chip--demo.v-envision__demochip", { text: "envisioned · demo" }),
    );

    const promptBar = el("div.v-envision__promptbar.card",
      el("div.v-envision__promptfield",
        icon("eye", { size: 18, class: "v-envision__prompticon" }),
        promptInput,
      ),
      el("div.v-envision__promptactions", seedReadout, varyBtn, goBtn),
    );

    // ── the envisioned set (tile grid) ───────────────────────────────────
    const setGrid = el("div.v-envision__grid", { role: "list", "aria-label": "Envisioned outputs" });
    const setCard = el("section.card.v-envision__panel.v-envision__setpanel",
      el("div.v-envision__panelhead",
        el("h2.v-envision__paneltitle", { text: "Envisioned set" }),
        el("p.v-envision__panelsub.text-faint", { text: "One model, one coherent style. Pick a tile to focus or fork it." }),
      ),
      setGrid,
    );

    // ── latent-space map + focus preview ─────────────────────────────────
    const mapCanvas = el("canvas.v-envision__mapcanvas", { "aria-hidden": "true" });
    const crosshair = el("button.v-envision__crosshair", {
      type: "button",
      "aria-label": "Latent position. Drag, or use arrow keys to interpolate styles.",
    });
    const mapStage = el("div.v-envision__mapstage", mapCanvas, crosshair);
    const mapCard = el("section.card.v-envision__panel.v-envision__mappanel",
      el("div.v-envision__panelhead",
        el("h2.v-envision__paneltitle", { text: "Latent map" }),
        el("p.v-envision__panelsub.text-faint", { text: "Drag the crosshair to interpolate between four style anchors." }),
      ),
      mapStage,
    );

    const focusCanvas = el("canvas.v-envision__focuscanvas", { "aria-hidden": "true" });
    const focusName = el("div.v-envision__focusname", { text: "" });
    const focusParams = el("div.v-envision__focusparams", { "aria-hidden": "true" });
    const forkFocusBtn = el("button.btn.btn--ghost.v-envision__forkfocus", { type: "button" },
      icon("branch", { size: 16 }), el("span", { text: "Fork to lineage" }));
    const focusCard = el("section.card.v-envision__panel.v-envision__focuspanel",
      el("div.v-envision__panelhead",
        el("h2.v-envision__paneltitle", { text: "Focused preview" }),
        focusName,
      ),
      el("div.v-envision__focuswrap", focusCanvas),
      focusParams,
      el("div.v-envision__focusactions", forkFocusBtn),
    );

    // ── lineage graph ────────────────────────────────────────────────────
    const lineageSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    lineageSvg.classList.add("v-envision__lineagesvg");
    lineageSvg.setAttribute("aria-hidden", "true");
    lineageSvg.setAttribute("preserveAspectRatio", "none");
    const lineageEmpty = el("p.v-envision__lineageempty.text-faint",
      { text: "Fork a focused style to grow a lineage of envisioned variants." });
    const lineageCard = el("section.card.v-envision__panel.v-envision__lineagepanel",
      el("div.v-envision__panelhead",
        el("h2.v-envision__paneltitle", { text: "Lineage" }),
        el("p.v-envision__panelsub.text-faint", { text: "Branch envisioned model variants. Click a node to focus it." }),
      ),
      el("div.v-envision__lineagestage", lineageSvg, lineageEmpty),
    );

    // ── compose layout ───────────────────────────────────────────────────
    const layout = el("div.v-envision__layout",
      el("div.v-envision__col.v-envision__col--main", setCard, lineageCard),
      el("div.v-envision__col.v-envision__col--side", mapCard, focusCard),
    );

    const sectionEl = el("section.v-envision", header, promptBar, layout);
    root.appendChild(sectionEl);

    // ── focus preview render (throttled to rAF) ──────────────────────────
    let focusDirty = false;
    let focusRaf = 0;
    let focusSize = { w: 0, h: 0 };
    const renderFocus = () => {
      focusRaf = 0;
      if (!state.focus) return;
      const rect = focusCanvas.getBoundingClientRect();
      const cssW = rect.width || 480;
      const cssH = (rect.height || cssW * 0.62);
      const { c2d, w, h } = fitCanvas(focusCanvas, cssW, cssH, FOCUS_MAX);
      focusSize = { w, h };
      // seedNoise blends with uv so movement subtly re-textures, but smoothly
      const sn = (state.baseSeed ^ 0x5eed) >>> 0;
      paintGenome(c2d, w, h, P, state.focus, sn);
    };
    const scheduleFocus = () => {
      if (focusRaf) return;
      focusRaf = requestAnimationFrame(renderFocus);
    };

    const formatParams = (g) => {
      // a tasteful subset, as if model knobs
      return [
        ["warp", g.warp], ["flow", g.flow], ["density", g.density],
        ["grain", g.grain], ["bands", g.bands], ["glow", g.glow],
      ];
    };
    const updateFocusParams = (g) => {
      while (focusParams.firstChild) focusParams.removeChild(focusParams.firstChild);
      for (const [k, v] of formatParams(g)) {
        focusParams.appendChild(el("div.v-envision__param",
          el("span.v-envision__paramlabel", { text: k }),
          el("span.v-envision__parambar", el("i", { style: { width: `${(v * 100).toFixed(0)}%` } })),
          el("span.v-envision__paramval.mono.tnum", { text: v.toFixed(2) }),
        ));
      }
    };

    const setFocus = (genome, label) => {
      state.focus = genome;
      focusName.textContent = label || styleName((state.baseSeed ^ Math.round(state.uv.u * 1e4) ^ Math.round(state.uv.v * 1e7)) >>> 0);
      updateFocusParams(genome);
      scheduleFocus();
    };

    // ── latent map: paint anchors + handle drag/keys ─────────────────────
    let mapSize = { w: 0, h: 0 };
    const paintMap = () => {
      const rect = mapStage.getBoundingClientRect();
      const cssW = rect.width || 280;
      const cssH = rect.height || 200;
      const { c2d, w, h } = fitCanvas(mapCanvas, cssW, cssH, 480);
      mapSize = { w, h };
      c2d.clearRect(0, 0, w, h);
      // soft well
      c2d.fillStyle = P.inset;
      c2d.fillRect(0, 0, w, h);
      if (!state.corners) return;
      // scatter: project a grid of small swatches showing the blended field
      const cols = 7, rows = 5;
      for (let yi = 0; yi < rows; yi++) {
        for (let xi = 0; xi < cols; xi++) {
          const u = xi / (cols - 1), v = yi / (rows - 1);
          const g = blend4(state.corners[0], state.corners[1], state.corners[2], state.corners[3], u, v);
          const cx = u * (w - 16) + 8, cy = v * (h - 16) + 8;
          const r = 5 + g.glow * 3;
          const halo = c2d.createRadialGradient(cx, cy, 0, cx, cy, r * 2.2);
          const col = hueColor(P, (g.hueA + g.hueB) / 2);
          halo.addColorStop(0, withAlpha(col, 0.9));
          halo.addColorStop(1, withAlpha(col, 0));
          c2d.fillStyle = halo;
          c2d.beginPath();
          c2d.arc(cx, cy, r * 2.2, 0, Math.PI * 2);
          c2d.fill();
        }
      }
      // corner labels (anchors brighter)
      c2d.fillStyle = withAlpha(P.goldBright, 0.9);
      const cornerPos = [[10, 10], [w - 10, 10], [10, h - 10], [w - 10, h - 10]];
      for (const [px, py] of cornerPos) {
        c2d.beginPath();
        c2d.arc(px, py, 3, 0, Math.PI * 2);
        c2d.fill();
      }
    };

    const placeCrosshair = () => {
      crosshair.style.left = `${(state.uv.u * 100).toFixed(2)}%`;
      crosshair.style.top = `${(state.uv.v * 100).toFixed(2)}%`;
    };

    const applyUV = (u, v) => {
      state.uv.u = Math.max(0, Math.min(1, u));
      state.uv.v = Math.max(0, Math.min(1, v));
      placeCrosshair();
      if (state.corners) {
        const g = blend4(state.corners[0], state.corners[1], state.corners[2], state.corners[3], state.uv.u, state.uv.v);
        setFocus(g);
      }
    };

    // pointer drag on the stage
    let dragging = false;
    const pointFromEvent = (ev) => {
      const rect = mapStage.getBoundingClientRect();
      const u = (ev.clientX - rect.left) / Math.max(1, rect.width);
      const v = (ev.clientY - rect.top) / Math.max(1, rect.height);
      applyUV(u, v);
    };
    const onDown = (ev) => {
      dragging = true;
      mapStage.setPointerCapture && ev.pointerId != null && mapStage.setPointerCapture(ev.pointerId);
      pointFromEvent(ev);
      ev.preventDefault();
    };
    const onMove = (ev) => { if (dragging) pointFromEvent(ev); };
    const onUp = () => { dragging = false; };
    addCleanup(on(mapStage, "pointerdown", onDown));
    addCleanup(on(mapStage, "pointermove", onMove));
    addCleanup(on(window, "pointerup", onUp));

    // keyboard on the crosshair
    addCleanup(on(crosshair, "keydown", (ev) => {
      const stepK = ev.shiftKey ? 0.12 : 0.04;
      let handled = true;
      if (ev.key === "ArrowLeft") applyUV(state.uv.u - stepK, state.uv.v);
      else if (ev.key === "ArrowRight") applyUV(state.uv.u + stepK, state.uv.v);
      else if (ev.key === "ArrowUp") applyUV(state.uv.u, state.uv.v - stepK);
      else if (ev.key === "ArrowDown") applyUV(state.uv.u, state.uv.v + stepK);
      else handled = false;
      if (handled) ev.preventDefault();
    }));

    // ── tiles ─────────────────────────────────────────────────────────────
    function buildTile(genome, idx) {
      const seed = (state.baseSeed ^ (state.variant * 0x1000) ^ (idx * 0x9e37)) >>> 0;
      const name = styleName(seed);
      const tileCanvas = el("canvas.v-envision__tilecanvas", { "aria-hidden": "true" });
      const focusAct = el("button.v-envision__tileact", { type: "button", title: "Focus", "aria-label": `Focus ${name}` },
        icon("eye", { size: 14 }));
      const forkAct = el("button.v-envision__tileact", { type: "button", title: "Fork to lineage", "aria-label": `Fork ${name}` },
        icon("branch", { size: 14 }));
      const tile = el("div.v-envision__tile", { role: "listitem" },
        el("div.v-envision__tilecanvaswrap", tileCanvas),
        el("div.v-envision__tilebar",
          el("span.v-envision__tilename", { text: name }),
          el("div.v-envision__tileacts", focusAct, forkAct),
        ),
      );
      // focus on activating the tile body
      const focusThis = () => {
        // place crosshair at this tile's "position" so the map stays coherent
        setFocus(genome, name);
        toast(`Focusing “${name}”`, "gold");
      };
      addCleanup(on(focusAct, "click", (e) => { e.stopPropagation(); focusThis(); }));
      addCleanup(on(forkAct, "click", (e) => { e.stopPropagation(); addLineageNode(genome, name, null); }));
      // render once (deferred so layout settles)
      requestAnimationFrame(() => {
        const rect = tileCanvas.getBoundingClientRect();
        const cssW = rect.width || 220;
        const cssH = (rect.height || cssW * 0.78);
        const { c2d, w, h } = fitCanvas(tileCanvas, cssW, cssH, TILE_MAX);
        paintGenome(c2d, w, h, P, genome, seed);
      });
      return tile;
    }

    function rebuildSet() {
      while (setGrid.firstChild) setGrid.removeChild(setGrid.firstChild);
      state.genomes = [];
      const count = 6;
      const base = genomeFromSeed((state.baseSeed ^ (state.variant * 0x7777)) >>> 0);
      // corners for the latent map: four siblings spanning the family
      state.corners = [
        jitterGenome(base, (state.baseSeed ^ 0xa1) >>> 0, 0.28),
        jitterGenome(base, (state.baseSeed ^ 0xb2) >>> 0, 0.28),
        jitterGenome(base, (state.baseSeed ^ 0xc3) >>> 0, 0.28),
        jitterGenome(base, (state.baseSeed ^ 0xd4) >>> 0, 0.28),
      ];
      for (let i = 0; i < count; i++) {
        const g = jitterGenome(base, (state.baseSeed ^ (state.variant * 0x1000) ^ (i * 0x9e37)) >>> 0, 0.16);
        state.genomes.push(g);
        setGrid.appendChild(buildTile(g, i));
      }
      // focus = centre of the latent field, fresh
      state.uv = { u: 0.5, v: 0.5 };
      placeCrosshair();
      applyUV(0.5, 0.5);
      paintMap();
    }

    // ── lineage ──────────────────────────────────────────────────────────
    function layoutLineage() {
      // simple tidy layout: depth → x, siblings spread on y
      const nodes = state.lineage;
      if (!nodes.length) { lineageEmpty.hidden = false; renderLineage(); return; }
      lineageEmpty.hidden = true;
      // assign depths
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const depthOf = (n) => {
        let d = 0, cur = n;
        while (cur.parent != null && byId.has(cur.parent)) { d++; cur = byId.get(cur.parent); }
        return d;
      };
      const depthBuckets = new Map();
      for (const n of nodes) {
        n.depth = depthOf(n);
        if (!depthBuckets.has(n.depth)) depthBuckets.set(n.depth, []);
        depthBuckets.get(n.depth).push(n);
      }
      const maxDepth = Math.max(...nodes.map((n) => n.depth));
      for (const [d, bucket] of depthBuckets) {
        bucket.forEach((n, i) => {
          n.x = maxDepth === 0 ? 0.5 : (d / maxDepth);
          n.y = (i + 1) / (bucket.length + 1);
        });
      }
      renderLineage();
    }

    function renderLineage() {
      while (lineageSvg.firstChild) lineageSvg.removeChild(lineageSvg.firstChild);
      const rect = lineageSvg.getBoundingClientRect();
      const w = rect.width || 600, h = rect.height || 160;
      lineageSvg.setAttribute("viewBox", `0 0 ${w} ${h}`);
      const PAD = 28;
      const px = (n) => PAD + n.x * (w - PAD * 2);
      const py = (n) => PAD + n.y * (h - PAD * 2);
      const NS = "http://www.w3.org/2000/svg";
      const byId = new Map(state.lineage.map((n) => [n.id, n]));
      // edges
      for (const n of state.lineage) {
        if (n.parent != null && byId.has(n.parent)) {
          const p = byId.get(n.parent);
          const path = document.createElementNS(NS, "path");
          const x1 = px(p), y1 = py(p), x2 = px(n), y2 = py(n);
          const mx = (x1 + x2) / 2;
          path.setAttribute("d", `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`);
          path.setAttribute("fill", "none");
          path.setAttribute("stroke", withAlpha(P.gold, 0.55));
          path.setAttribute("stroke-width", "1.5");
          lineageSvg.appendChild(path);
        }
      }
      // nodes
      for (const n of state.lineage) {
        const gEl = document.createElementNS(NS, "g");
        gEl.classList.add("v-envision__lnode");
        gEl.setAttribute("tabindex", "0");
        gEl.setAttribute("role", "button");
        gEl.setAttribute("aria-label", `Focus lineage variant ${n.label}`);
        const cx = px(n), cy = py(n);
        const col = hueColor(P, (n.genome.hueA + n.genome.hueB) / 2);
        const halo = document.createElementNS(NS, "circle");
        halo.setAttribute("cx", cx); halo.setAttribute("cy", cy); halo.setAttribute("r", 13);
        halo.setAttribute("fill", withAlpha(col, 0.18));
        const dot = document.createElementNS(NS, "circle");
        dot.setAttribute("cx", cx); dot.setAttribute("cy", cy); dot.setAttribute("r", 6);
        dot.setAttribute("fill", col);
        dot.setAttribute("stroke", withAlpha(P.goldBright, 0.8));
        dot.setAttribute("stroke-width", "1");
        const label = document.createElementNS(NS, "text");
        label.setAttribute("x", cx); label.setAttribute("y", cy + 24);
        label.setAttribute("text-anchor", "middle");
        label.setAttribute("class", "v-envision__lnodelabel");
        label.textContent = n.label;
        gEl.appendChild(halo); gEl.appendChild(dot); gEl.appendChild(label);
        const act = () => { setFocus(n.genome, n.label); };
        gEl.addEventListener("click", act);
        gEl.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); act(); }
        });
        lineageSvg.appendChild(gEl);
      }
    }

    function addLineageNode(genome, label, parentId) {
      const id = state.nextNodeId++;
      // pick parent: explicit, else last-focused node if any, else root
      let parent = parentId;
      if (parent == null && state.lineage.length) {
        parent = state.lineage[state.lineage.length - 1].id;
      }
      state.lineage.push({ id, label, parent, genome: jitterGenome(genome, (hashString(label) ^ id) >>> 0, 0.06) });
      layoutLineage();
      toast(`Forked “${label}” into lineage`, "jade");
    }

    addCleanup(on(forkFocusBtn, "click", () => {
      if (!state.focus) return;
      addLineageNode(state.focus, focusName.textContent || "Variant", null);
    }));

    // ── prompt → seed → set ──────────────────────────────────────────────
    function envision(fromPrompt) {
      const text = promptInput.value.trim() || "aurum";
      state.prompt = text;
      state.baseSeed = hashString(text);
      if (fromPrompt) state.variant = 0;
      seedReadout.textContent = `seed ${(state.baseSeed >>> 0).toString(16).padStart(8, "0")}`;
      rebuildSet();
    }

    addCleanup(on(goBtn, "click", () => envision(true)));
    addCleanup(on(promptInput, "keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); envision(true); }
    }));
    addCleanup(on(varyBtn, "click", () => {
      state.variant = (state.variant + 1) >>> 0;
      seedReadout.textContent = `seed ${(state.baseSeed >>> 0).toString(16).padStart(8, "0")} · v${state.variant}`;
      rebuildSet();
      toast("Varied seed — sibling outputs", "gold");
    }));

    // ── ambient shimmer (only animation; gated) ──────────────────────────
    // A slow, cheap drift of the focus canvas opacity/sheen via CSS class; the
    // expensive paints never re-run on a timer. We just toggle a "breathing"
    // class that CSS animates, and CSS itself respects reduced-motion.
    let shimmerOn = false;
    const setShimmer = (want) => {
      if (want === shimmerOn) return;
      shimmerOn = want;
      sectionEl.classList.toggle("is-breathing", want);
    };
    const updateShimmer = () => setShimmer(motion.prefersMotion() && !document.hidden);
    addCleanup(on(document, "visibilitychange", updateShimmer));

    // ── responsive repaint on resize (throttled via rAF) ─────────────────
    let resizeRaf = 0;
    const onResize = () => {
      if (resizeRaf) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        paintMap();
        scheduleFocus();
        renderLineage();
        // tiles: repaint each from its stored genome
        const tileCanvases = setGrid.querySelectorAll(".v-envision__tilecanvas");
        tileCanvases.forEach((cv, i) => {
          const g = state.genomes[i];
          if (!g) return;
          const rect = cv.getBoundingClientRect();
          const cssW = rect.width || 220;
          const cssH = rect.height || cssW * 0.78;
          const { c2d, w, h } = fitCanvas(cv, cssW, cssH, TILE_MAX);
          const seed = (state.baseSeed ^ (state.variant * 0x1000) ^ (i * 0x9e37)) >>> 0;
          paintGenome(c2d, w, h, P, g, seed);
        });
      });
    };
    let resizeObs = null;
    if (typeof ResizeObserver === "function") {
      resizeObs = new ResizeObserver(onResize);
      resizeObs.observe(sectionEl);
      addCleanup(() => resizeObs.disconnect());
    } else {
      addCleanup(on(window, "resize", onResize));
    }

    // ── boot ─────────────────────────────────────────────────────────────
    // Defer first paint one frame so the canvases have layout dimensions.
    requestAnimationFrame(() => {
      envision(true);
      updateShimmer();
    });

    // ── teardown ─────────────────────────────────────────────────────────
    return () => {
      if (focusRaf) cancelAnimationFrame(focusRaf);
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      for (const fn of cleanups) { try { fn(); } catch { /* ignore */ } }
    };
  },
};

// local `on` helper mirroring core/dom.js semantics (returns an unsubscribe).
// We avoid importing to keep this view fully self-contained for the listeners
// we attach to window/document; ctx provides el/icon/etc.
function on(node, ev, fn, opts) {
  node.addEventListener(ev, fn, opts);
  return () => node.removeEventListener(ev, fn, opts);
}
