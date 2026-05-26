// views/forge.js — "Forge": the architecture design instrument.
//
// An aspirational launchpad to DESIGN a new (visual) model. A node/flow canvas
// where you assemble an architecture left→right — Input/Patch-Embed → Encoder
// Blocks (×N) → Projection → MTP/NextN Head → Output — on an SVG layer, with
// gold-ribbon connections. Select a node to edit its hyperparameters in the
// inspector; the spec panel computes estimated params, VRAM at the chosen
// quant, target file size, and whether the model carries an MTP head (a
// yield-bearing asset). The Forge CTA mints a config card + the equivalent
// `qwentize` command(s) it maps to — clearly DEMO/aspirational.
//
// There is no design backend: everything here is honest, in-browser estimation
// (clearly tagged demo). Owns ONLY this file and css/forge.css. Vanilla, no
// deps, offline-clean. Export shape is frozen:
//   { id:'forge', title:'Forge', icon:'anvil', nav:true, order:7, mount }.

import { on } from "../core/dom.js";

// ── Block-type catalog ───────────────────────────────────────────────────────
// Each type declares: the knobs it exposes, sane defaults, an accent tone, and a
// param-estimator f(p, ctx) → number of parameters this node contributes. The
// estimators are deliberately transparent transformer-arithmetic, not a real
// builder — believable, swappable later for a true `qwentize` planner.
const BLOCKS = {
  input: {
    label: "Input / Tokens",
    sub: "token + position embedding",
    icon: "model",
    tone: "ink",
    terminal: "in",
    knobs: [
      { key: "vocab", label: "vocab size", type: "int", min: 1000, max: 300000, step: 1000, def: 151936 },
      { key: "dim", label: "model dim", type: "int", min: 64, max: 16384, step: 64, def: 2048 },
      { key: "ctx", label: "context len", type: "int", min: 512, max: 1048576, step: 512, def: 32768 },
    ],
    params: (p) => p.vocab * p.dim, // token embedding table
  },
  patch: {
    label: "Patch Embed",
    sub: "image → patch tokens",
    icon: "eye",
    tone: "cyan",
    knobs: [
      { key: "patch", label: "patch size", type: "int", min: 4, max: 32, step: 2, def: 14 },
      { key: "channels", label: "in channels", type: "int", min: 1, max: 4, step: 1, def: 3 },
      { key: "dim", label: "embed dim", type: "int", min: 64, max: 8192, step: 64, def: 1280 },
    ],
    params: (p) => p.channels * p.patch * p.patch * p.dim + p.dim,
  },
  attn: {
    label: "Attention Block",
    sub: "multi-head self-attention",
    icon: "layers",
    tone: "gold",
    knobs: [
      { key: "dim", label: "model dim", type: "int", min: 64, max: 16384, step: 64, def: 2048 },
      { key: "layers", label: "layers ×N", type: "int", min: 1, max: 128, step: 1, def: 24 },
      { key: "heads", label: "heads", type: "int", min: 1, max: 128, step: 1, def: 16 },
    ],
    // per layer: qkv (3·d²) + out proj (d²) = 4·d²
    params: (p) => p.layers * 4 * p.dim * p.dim,
  },
  mlp: {
    label: "MLP / FFN",
    sub: "feed-forward expansion",
    icon: "branch",
    tone: "gold",
    knobs: [
      { key: "dim", label: "model dim", type: "int", min: 64, max: 16384, step: 64, def: 2048 },
      { key: "layers", label: "layers ×N", type: "int", min: 1, max: 128, step: 1, def: 24 },
      { key: "mlpRatio", label: "mlp ratio", type: "float", min: 1, max: 8, step: 0.5, def: 4 },
    ],
    // per layer: up + down ≈ 2 · d · (ratio·d)
    params: (p) => Math.round(p.layers * 2 * p.dim * (p.mlpRatio * p.dim)),
  },
  vision: {
    label: "Vision Encoder",
    sub: "ViT tower (frozen-ish)",
    icon: "eye",
    tone: "cyan",
    knobs: [
      { key: "dim", label: "vision dim", type: "int", min: 64, max: 8192, step: 64, def: 1280 },
      { key: "layers", label: "layers ×N", type: "int", min: 1, max: 64, step: 1, def: 32 },
      { key: "mlpRatio", label: "mlp ratio", type: "float", min: 1, max: 8, step: 0.5, def: 4 },
    ],
    // per layer: attn 4d² + mlp 2·ratio·d²
    params: (p) => Math.round(p.layers * (4 + 2 * p.mlpRatio) * p.dim * p.dim),
  },
  cross: {
    label: "Cross-Attn",
    sub: "vision → text bridge",
    icon: "branch",
    tone: "cyan",
    knobs: [
      { key: "dim", label: "model dim", type: "int", min: 64, max: 16384, step: 64, def: 2048 },
      { key: "ctxDim", label: "context dim", type: "int", min: 64, max: 8192, step: 64, def: 1280 },
      { key: "layers", label: "layers ×N", type: "int", min: 1, max: 64, step: 1, def: 4 },
    ],
    // per layer: q (d²) + kv from context (2·d·ctxDim) + out (d²)
    params: (p) => Math.round(p.layers * (2 * p.dim * p.dim + 2 * p.dim * p.ctxDim)),
  },
  proj: {
    label: "Projection",
    sub: "modality / output projector",
    icon: "scales",
    tone: "ink",
    knobs: [
      { key: "inDim", label: "in dim", type: "int", min: 64, max: 16384, step: 64, def: 1280 },
      { key: "outDim", label: "out dim", type: "int", min: 64, max: 16384, step: 64, def: 2048 },
    ],
    params: (p) => p.inDim * p.outDim + p.outDim,
  },
  mtp: {
    label: "MTP / NextN Head",
    sub: "block 64 · fire ahead",
    icon: "arrow",
    tone: "cyan",
    isMtp: true,
    knobs: [
      { key: "dim", label: "model dim", type: "int", min: 64, max: 16384, step: 64, def: 2048 },
      { key: "heads", label: "draft heads", type: "int", min: 1, max: 8, step: 1, def: 1 },
      { key: "vocab", label: "vocab size", type: "int", min: 1000, max: 300000, step: 1000, def: 151936 },
    ],
    // a thin NextN head: a transformer-ish layer (4d²+8d²) + lm-head tie weight
    // per draft head, plus the unembed projection.
    params: (p) => Math.round(p.heads * (12 * p.dim * p.dim) + p.dim * p.vocab),
  },
  quant: {
    label: "Quantizer",
    sub: "GGUF cast target",
    icon: "ingot",
    tone: "gold",
    isQuant: true,
    knobs: [
      { key: "target", label: "quant target", type: "select", options: ["fp16", "Q8_0", "Q6_K", "Q5_K_M", "Q4_K_M", "Q3_K_M"], def: "Q4_K_M" },
    ],
    params: () => 0, // no params; sets the cast for the whole graph
  },
  output: {
    label: "Output / Logits",
    sub: "lm head → next token",
    icon: "send",
    tone: "ink",
    terminal: "out",
    knobs: [
      { key: "dim", label: "model dim", type: "int", min: 64, max: 16384, step: 64, def: 2048 },
      { key: "vocab", label: "vocab size", type: "int", min: 1000, max: 300000, step: 1000, def: 151936 },
    ],
    params: (p) => p.dim * p.vocab,
  },
};

// Palette order — what the "add node" rail offers.
const PALETTE = ["input", "patch", "attn", "mlp", "vision", "cross", "proj", "mtp", "quant", "output"];

// Bytes-per-weight by quant target (effective, incl. K-quant overhead). Used for
// VRAM + file-size estimates. Honest enough to feel real.
const BYTES_PER_WEIGHT = {
  fp16: 2.0,
  Q8_0: 1.06,
  Q6_K: 0.82,
  Q5_K_M: 0.69,
  Q4_K_M: 0.56,
  Q3_K_M: 0.44,
};

// A believable starter graph: the "Qwen-MTP starter" — a text decoder that
// carries a NextN head, quantized to Q4_K_M. Shaped like the canonical workflow
// in the qwentize README (head-bearing GGUF, fire ahead / verify behind).
const STARTERS = {
  qwenMtp: {
    label: "Qwen-MTP starter",
    sub: "text decoder + NextN head · Q4_K_M",
    nodes: [
      { type: "input", x: 40, y: 60 },
      { type: "attn", x: 280, y: 60, knobs: { dim: 2048, layers: 36, heads: 16 } },
      { type: "mlp", x: 520, y: 60, knobs: { dim: 2048, layers: 36, mlpRatio: 4 } },
      { type: "mtp", x: 760, y: 60, knobs: { dim: 2048, heads: 1, vocab: 151936 } },
      { type: "quant", x: 1000, y: 60, knobs: { target: "Q4_K_M" } },
      { type: "output", x: 1000, y: 200 },
    ],
  },
  visionMtp: {
    label: "Vision-MTP",
    sub: "ViT tower → cross-attn → decoder + head",
    nodes: [
      { type: "patch", x: 40, y: 40 },
      { type: "vision", x: 280, y: 40, knobs: { dim: 1280, layers: 32, mlpRatio: 4 } },
      { type: "proj", x: 520, y: 40, knobs: { inDim: 1280, outDim: 2048 } },
      { type: "cross", x: 760, y: 40, knobs: { dim: 2048, ctxDim: 1280, layers: 6 } },
      { type: "attn", x: 280, y: 220, knobs: { dim: 2048, layers: 28, heads: 16 } },
      { type: "mlp", x: 520, y: 220, knobs: { dim: 2048, layers: 28, mlpRatio: 4 } },
      { type: "mtp", x: 760, y: 220, knobs: { dim: 2048, heads: 1, vocab: 151936 } },
      { type: "quant", x: 1000, y: 220, knobs: { target: "Q4_K_M" } },
      { type: "output", x: 1000, y: 40 },
    ],
  },
};

const NODE_W = 188;
const NODE_H = 96;

let UID = 0;
const nextId = () => "n" + ++UID;

export default {
  id: "forge",
  title: "Forge",
  icon: "anvil",
  nav: true,
  order: 7,

  async mount(root, ctx) {
    const { el, icon, fmt, motion, toast } = ctx;
    const cleanups = [];
    const addCleanup = (fn) => { if (typeof fn === "function") cleanups.push(fn); };

    // ── Graph model ───────────────────────────────────────────────────────
    // nodes: [{id, type, x, y, knobs:{}}]; edges: [{from, to}] (manual + auto).
    const G = { nodes: [], edges: [], selected: null };

    const makeNode = (type, x, y, knobs) => {
      const spec = BLOCKS[type];
      const k = {};
      for (const kn of spec.knobs) k[kn.key] = kn.def;
      if (knobs) Object.assign(k, knobs);
      return { id: nextId(), type, x: x || 40, y: y || 60, knobs: k };
    };

    const loadStarter = (key) => {
      const s = STARTERS[key];
      if (!s) return;
      G.nodes = s.nodes.map((n) => makeNode(n.type, n.x, n.y, n.knobs));
      // auto-chain sequentially (skip the detached output for the starter)
      G.edges = [];
      autoChain();
      G.selected = G.nodes.length ? G.nodes[0].id : null;
      renderAll();
      announce("Loaded " + s.label + " — " + G.nodes.length + " blocks.");
    };

    // Auto-chain: connect nodes left→right by x position into one sequence,
    // unless edges already exist. Keeps the demo "it just flows" feel.
    const autoChain = () => {
      if (G.edges.length) return;
      const ordered = G.nodes.slice().sort((a, b) => a.x - b.x || a.y - b.y);
      for (let i = 0; i < ordered.length - 1; i++) {
        G.edges.push({ from: ordered[i].id, to: ordered[i + 1].id });
      }
    };

    const addNode = (type) => {
      // place to the right of the rightmost node, same lane
      let x = 40, y = 60;
      if (G.nodes.length) {
        const last = G.nodes.reduce((a, b) => (b.x > a.x ? b : a));
        x = Math.min(last.x + 240, 1400);
        y = last.y;
      }
      const node = makeNode(type, x, y);
      const prevRight = G.nodes.length ? G.nodes.reduce((a, b) => (b.x > a.x ? b : a)) : null;
      G.nodes.push(node);
      if (prevRight) G.edges.push({ from: prevRight.id, to: node.id });
      G.selected = node.id;
      renderAll();
      announce("Added " + BLOCKS[type].label + ".");
      const node$ = nodeLayer.querySelector('[data-node="' + node.id + '"]');
      if (node$) motion.enter(node$);
    };

    const deleteNode = (id) => {
      const n = G.nodes.find((x) => x.id === id);
      if (!n) return;
      G.nodes = G.nodes.filter((x) => x.id !== id);
      G.edges = G.edges.filter((e) => e.from !== id && e.to !== id);
      if (G.selected === id) G.selected = G.nodes.length ? G.nodes[0].id : null;
      renderAll();
      announce("Removed " + BLOCKS[n.type].label + ".");
    };

    const select = (id) => {
      G.selected = id;
      renderNodes();
      renderInspector();
      renderNodeList();
    };

    // ── Header ──────────────────────────────────────────────────────────────
    const header = el("header.v-forge__header",
      el("div.v-forge__heading",
        el("h1.v-forge__title", { text: "Forge" }),
        el("p.v-forge__tagline",
          el("span.v-forge__crucible", { aria: { hidden: "true" }, text: "▰▰▰" }),
          el("span", { text: "design an asset — assemble it, price it, mint the command" }),
        ),
      ),
      el("div.v-forge__headmeta",
        el("span.chip.chip--demo", { text: "demo · in-browser estimate" }),
      ),
    );

    // ── The node palette (add-node rail) ──────────────────────────────────────
    const paletteEl = el("div.v-forge__palette", { role: "toolbar", aria: { label: "Block palette" } });
    for (const type of PALETTE) {
      const spec = BLOCKS[type];
      const btn = el("button.v-forge__paletteitem", {
        type: "button",
        class: "is-" + spec.tone,
        aria: { label: "Add " + spec.label },
        title: "Add " + spec.label,
        on: { click: () => addNode(type) },
      },
        icon(spec.icon, { size: 16 }),
        el("span.v-forge__palettelabel", { text: spec.label }),
        el("span.v-forge__paletteadd", { aria: { hidden: "true" }, text: "+" }),
      );
      paletteEl.appendChild(btn);
    }

    // ── The canvas (SVG edges + HTML node cards on top) ───────────────────────
    const edgeSvg = el("svg.v-forge__edges", {
      aria: { hidden: "true" },
      preserveAspectRatio: "none",
    });
    // gold-ribbon gradient defs
    const defs = el("defs",
      gradientDef("forge-ribbon", [
        ["0%", "var(--gold-bright)"],
        ["55%", "var(--gold)"],
        ["100%", "var(--gold-deep)"],
      ]),
    );
    edgeSvg.appendChild(defs);
    const edgePaths = el("g.v-forge__edgepaths");
    edgeSvg.appendChild(edgePaths);

    const nodeLayer = el("div.v-forge__nodes");

    const emptyState = buildEmptyState(el, icon, loadStarter);

    const canvasInner = el("div.v-forge__canvasinner",
      edgeSvg,
      nodeLayer,
      emptyState,
    );
    const canvas = el("div.v-forge__canvas", {
      role: "application",
      tabindex: "0",
      aria: { label: "Architecture canvas. Use the palette to add blocks; click a block to select; arrow keys nudge the selected block; Delete removes it." },
      on: {
        keydown: onCanvasKey,
        pointerdown: (e) => { if (e.target === canvas || e.target === canvasInner) select(null); },
      },
    }, canvasInner);

    const canvasCard = el("section.card.v-forge__stage",
      el("div.v-forge__stagehead",
        el("h2.v-forge__cardtitle", { text: "Design canvas" }),
        el("div.v-forge__stageactions",
          el("button.btn.btn--ghost.v-forge__btnsm", {
            type: "button",
            on: { click: () => { G.nodes = []; G.edges = []; G.selected = null; renderAll(); announce("Canvas cleared."); } },
          }, "Clear"),
          el("button.btn.btn--ghost.v-forge__btnsm", {
            type: "button",
            title: "Auto-connect blocks left to right",
            on: { click: () => { G.edges = []; autoChain(); renderEdges(); renderSpec(); announce("Re-chained the flow."); } },
          }, "Re-chain"),
        ),
      ),
      paletteEl,
      canvas,
      el("p.v-forge__caption.text-faint", {
        text: "Drag blocks to arrange the flow left→right. Ribbons are connections. " +
          "Keyboard: Tab to a block, arrows to nudge, Enter to inspect, Delete to remove.",
      }),
    );

    // ── Inspector (right) ─────────────────────────────────────────────────────
    const inspectorBody = el("div.v-forge__inspbody");
    const inspector = el("section.card.v-forge__inspector",
      el("div.v-forge__insphead",
        el("h2.v-forge__cardtitle", { text: "Inspector" }),
        el("span.v-forge__inspkind.text-faint", { text: "—" }),
      ),
      inspectorBody,
    );

    // ── Node list (accessible mirror of the canvas) ──────────────────────────
    const nodeListEl = el("ul.v-forge__nodelist", { role: "listbox", aria: { label: "Blocks in the design" } });
    const nodeListCard = el("section.card.v-forge__nodelistcard",
      el("h2.v-forge__cardtitle", { text: "Blocks" }),
      el("p.v-forge__cardsub.text-faint", { text: "Every block on the canvas, keyboard-reachable." }),
      nodeListEl,
    );

    // ── Spec / prospectus panel ───────────────────────────────────────────────
    const specParams = el("strong.v-forge__bignum.tnum.text-gold", { text: "0" });
    const specVram = el("strong.v-forge__bignum.tnum.text-cyan", { text: "0" });
    const specSize = el("strong.v-forge__bignum.tnum.text-gold", { text: "0" });
    const specYield = el("span.v-forge__yield", { text: "—" });
    const specRows = el("div.v-forge__specrows");
    const specCard = el("section.card.v-forge__spec",
      el("div.v-forge__spechead",
        el("h2.v-forge__cardtitle", { text: "Model prospectus" }),
        el("span.chip.chip--demo", { text: "estimate" }),
      ),
      el("div.v-forge__bigstats",
        bigStat(el, specParams, "parameters", "the size of the asset"),
        bigStat(el, specVram, "VRAM @ quant", "load + KV headroom"),
        bigStat(el, specSize, "GGUF file", "on disk, quantized"),
      ),
      el("div.v-forge__yieldrow",
        el("span.v-forge__yieldlbl.text-faint", { text: "MTP head" }),
        specYield,
      ),
      specRows,
    );

    // ── Forge CTA (config card + qwentize commands) ───────────────────────────
    const forgeOutput = el("div.v-forge__output", { hidden: true });
    const forgeBtn = el("button.btn.btn--gold.v-forge__forgebtn", {
      type: "button",
      on: { click: () => forgeIt() },
    }, icon("anvil", { size: 18 }), el("span", { text: "Forge it" }));
    const ctaCard = el("section.card.v-forge__cta",
      el("div.v-forge__ctahead",
        el("div",
          el("h2.v-forge__cardtitle", { text: "Forge the asset" }),
          el("p.v-forge__cardsub.text-muted", {
            text: "Mint a config card and the qwentize commands that build it. " +
              "Aspirational — no design backend runs.",
          }),
        ),
        forgeBtn,
      ),
      forgeOutput,
    );

    // ── aria-live announcer ───────────────────────────────────────────────────
    const liveRegion = el("div.sr-only", { aria: { live: "polite" } });
    const announce = (msg) => { liveRegion.textContent = ""; liveRegion.textContent = msg; };

    // ── Assemble layout ───────────────────────────────────────────────────────
    const view = el("section.v-forge",
      header,
      el("div.v-forge__grid",
        el("div.v-forge__main", canvasCard, ctaCard),
        el("aside.v-forge__side", inspector, specCard, nodeListCard),
      ),
      liveRegion,
    );
    root.appendChild(view);

    motion.stagger(
      [header, canvasCard, inspector, specCard, nodeListCard, ctaCard],
      (e) => motion.enter(e),
      { delay: 50 },
    );

    // ── Rendering ─────────────────────────────────────────────────────────────
    function renderAll() {
      renderNodes();
      renderEdges();
      renderInspector();
      renderNodeList();
      renderSpec();
      emptyState.hidden = G.nodes.length > 0;
      forgeOutput.hidden = true; // stale once the graph changes
    }

    function renderNodes() {
      while (nodeLayer.firstChild) nodeLayer.removeChild(nodeLayer.firstChild);
      let maxRight = 0, maxBottom = 0;
      for (const n of G.nodes) {
        const spec = BLOCKS[n.type];
        const isSel = n.id === G.selected;
        const card = el("div.v-forge__node", {
          dataset: { node: n.id },
          class: "is-" + spec.tone + (isSel ? " is-selected" : ""),
          role: "button",
          tabindex: "0",
          aria: { label: spec.label + " block" + (isSel ? ", selected" : ""), pressed: String(isSel) },
          style: { left: n.x + "px", top: n.y + "px", width: NODE_W + "px" },
          on: {
            pointerdown: (e) => startDrag(e, n),
            keydown: (e) => onNodeKey(e, n),
            focus: () => { if (G.selected !== n.id) select(n.id); },
          },
        },
          el("div.v-forge__nodehead",
            el("span.v-forge__nodeicon", icon(spec.icon, { size: 16 })),
            el("span.v-forge__nodetitle", { text: spec.label }),
            el("button.v-forge__nodedel", {
              type: "button",
              title: "Delete block",
              aria: { label: "Delete " + spec.label },
              on: { click: (e) => { e.stopPropagation(); deleteNode(n.id); }, pointerdown: (e) => e.stopPropagation() },
            }, icon("close", { size: 12 })),
          ),
          el("div.v-forge__nodesub.text-faint", { text: spec.sub }),
          el("div.v-forge__nodestat.tnum",
            spec.isQuant
              ? el("span.text-gold", { text: n.knobs.target })
              : el("span.text-muted", { text: nodeParamLabel(n) }),
          ),
          el("span.v-forge__port.is-in", { aria: { hidden: "true" } }),
          el("span.v-forge__port.is-out", { aria: { hidden: "true" } }),
        );
        nodeLayer.appendChild(card);
        maxRight = Math.max(maxRight, n.x + NODE_W);
        maxBottom = Math.max(maxBottom, n.y + NODE_H);
      }
      // grow the canvas inner so everything is reachable / scrollable
      canvasInner.style.minWidth = Math.max(maxRight + 80, 600) + "px";
      canvasInner.style.minHeight = Math.max(maxBottom + 80, 360) + "px";
    }

    function renderEdges() {
      while (edgePaths.firstChild) edgePaths.removeChild(edgePaths.firstChild);
      const byId = Object.fromEntries(G.nodes.map((n) => [n.id, n]));
      for (const e of G.edges) {
        const a = byId[e.from], b = byId[e.to];
        if (!a || !b) continue;
        const x1 = a.x + NODE_W, y1 = a.y + NODE_H / 2;
        const x2 = b.x, y2 = b.y + NODE_H / 2;
        const dx = Math.max(40, Math.abs(x2 - x1) * 0.5);
        const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        const path = el("path.v-forge__ribbon", { d, fill: "none" });
        edgePaths.appendChild(path);
        // a faint flowing core line on top
        const core = el("path.v-forge__ribbonflow", { d, fill: "none" });
        edgePaths.appendChild(core);
      }
    }

    function renderInspector() {
      while (inspectorBody.firstChild) inspectorBody.removeChild(inspectorBody.firstChild);
      const kind = inspector.querySelector(".v-forge__inspkind");
      const n = G.nodes.find((x) => x.id === G.selected);
      if (!n) {
        kind.textContent = "—";
        inspectorBody.appendChild(el("p.v-forge__inspempty.text-faint", {
          text: "Select a block to tune its hyperparameters. Changes update the prospectus live.",
        }));
        return;
      }
      const spec = BLOCKS[n.type];
      kind.textContent = spec.label;
      for (const kn of spec.knobs) {
        inspectorBody.appendChild(knobControl(el, kn, n.knobs[kn.key], (val) => {
          n.knobs[kn.key] = val;
          // node face + spec react live
          const face = nodeLayer.querySelector('[data-node="' + n.id + '"] .v-forge__nodestat');
          if (face) {
            while (face.firstChild) face.removeChild(face.firstChild);
            face.appendChild(spec.isQuant
              ? el("span.text-gold", { text: n.knobs.target })
              : el("span.text-muted", { text: nodeParamLabel(n) }));
          }
          renderSpec();
          forgeOutput.hidden = true;
        }));
      }
    }

    function renderNodeList() {
      while (nodeListEl.firstChild) nodeListEl.removeChild(nodeListEl.firstChild);
      if (!G.nodes.length) {
        nodeListEl.appendChild(el("li.v-forge__nodelistempty.text-faint", { text: "No blocks yet." }));
        return;
      }
      const ordered = G.nodes.slice().sort((a, b) => a.x - b.x || a.y - b.y);
      for (const n of ordered) {
        const spec = BLOCKS[n.type];
        const sel = n.id === G.selected;
        const li = el("li.v-forge__nodelistitem", {
          role: "option",
          tabindex: "0",
          class: sel ? "is-selected" : "",
          aria: { selected: String(sel) },
          on: {
            click: () => { select(n.id); focusNode(n.id); },
            keydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(n.id); focusNode(n.id); } },
          },
        },
          el("span.v-forge__nodelisticon", { class: "is-" + spec.tone }, icon(spec.icon, { size: 14 })),
          el("span.v-forge__nodelistlabel", { text: spec.label }),
          el("span.v-forge__nodeliststat.tnum.text-faint", { text: spec.isQuant ? n.knobs.target : nodeParamLabel(n) }),
        );
        nodeListEl.appendChild(li);
      }
    }

    function renderSpec() {
      const m = computeSpec(G);
      motion.countUp(specParams, m.params, (v) => fmt.numCompact(v));
      motion.countUp(specVram, m.vramBytes, (v) => fmt.bytes(v));
      motion.countUp(specSize, m.fileBytes, (v) => fmt.bytes(v));

      specYield.textContent = m.hasMtp ? "YES · yield-bearing" : "none";
      specYield.classList.toggle("is-yield", m.hasMtp);
      specYield.classList.toggle("is-none", !m.hasMtp);

      while (specRows.firstChild) specRows.removeChild(specRows.firstChild);
      specRows.appendChild(specRow(el, "blocks", String(G.nodes.length)));
      specRows.appendChild(specRow(el, "quant target", m.quant));
      specRows.appendChild(specRow(el, "bytes / weight", m.bytesPerWeight.toFixed(2) + " B"));
      specRows.appendChild(specRow(el, "modality", m.hasVision ? "vision + text" : "text-only"));
      if (m.hasMtp) {
        specRows.appendChild(specRow(el, "draft heads", String(m.draftHeads), "cyan"));
      }
    }

    // ── The Forge: config card + qwentize commands ────────────────────────────
    function forgeIt() {
      if (!G.nodes.length) { toast("Add some blocks first.", "info"); return; }
      const m = computeSpec(G);
      const cfg = buildConfig(G, m);
      const cmds = buildCommands(G, m);

      while (forgeOutput.firstChild) forgeOutput.removeChild(forgeOutput.firstChild);

      // pretty config card
      const cfgJson = JSON.stringify(cfg, null, 2);
      const cfgPre = el("pre.v-forge__code", { tabindex: "0", aria: { label: "Model config JSON" } },
        el("code", { text: cfgJson }));
      forgeOutput.appendChild(
        el("div.v-forge__outblock",
          el("div.v-forge__outhead",
            el("span.v-forge__outtitle",
              icon("model", { size: 14 }),
              el("span", { text: cfg.name + ".forge.json" }),
            ),
            copyBtn(el, icon, () => cfgJson, "config", toast),
          ),
          cfgPre,
        ),
      );

      // command(s)
      const cmdText = cmds.join("\n");
      const cmdPre = el("pre.v-forge__code.is-cmd", { tabindex: "0", aria: { label: "qwentize commands" } },
        el("code", cmds.map((c) => el("span.v-forge__cmdline",
          el("span.v-forge__prompt", { aria: { hidden: "true" }, text: "$ " }),
          el("span", { text: c }),
        ))));
      forgeOutput.appendChild(
        el("div.v-forge__outblock",
          el("div.v-forge__outhead",
            el("span.v-forge__outtitle",
              icon("bolt", { size: 14 }),
              el("span", { text: "qwentize commands" }),
              el("span.chip.chip--demo", { text: "aspirational" }),
            ),
            copyBtn(el, icon, () => cmdText, "commands", toast),
          ),
          cmdPre,
        ),
      );

      forgeOutput.hidden = false;
      motion.rise(forgeOutput);
      announce("Forged config and " + cmds.length + " command" + (cmds.length === 1 ? "" : "s") + ".");
      toast(m.hasMtp ? "Forged a yield-bearing design." : "Forged your design.", "gold");
    }

    // ── Drag (pointer events) ─────────────────────────────────────────────────
    let drag = null;
    function startDrag(e, n) {
      if (e.button != null && e.button !== 0) return;
      select(n.id);
      focusNode(n.id);
      const card = e.currentTarget;
      const rect = canvasInner.getBoundingClientRect();
      drag = {
        id: n.id, node: n, card,
        offX: e.clientX - rect.left - n.x,
        offY: e.clientY - rect.top - n.y,
        moved: false,
      };
      try { card.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      card.classList.add("is-dragging");
      e.preventDefault();
    }
    const onMove = (e) => {
      if (!drag) return;
      const rect = canvasInner.getBoundingClientRect();
      const nx = Math.max(0, e.clientX - rect.left - drag.offX);
      const ny = Math.max(0, e.clientY - rect.top - drag.offY);
      drag.node.x = Math.round(nx);
      drag.node.y = Math.round(ny);
      drag.card.style.left = drag.node.x + "px";
      drag.card.style.top = drag.node.y + "px";
      drag.moved = true;
      renderEdges();
    };
    const onUp = () => {
      if (!drag) return;
      drag.card.classList.remove("is-dragging");
      drag = null;
      renderNodeList(); // order may have changed
      renderSpec();
    };
    addCleanup(on(window, "pointermove", onMove));
    addCleanup(on(window, "pointerup", onUp));
    addCleanup(on(window, "pointercancel", onUp));

    // ── Keyboard ──────────────────────────────────────────────────────────────
    function onNodeKey(e, n) {
      const STEP = e.shiftKey ? 24 : 8;
      if (e.key === "ArrowLeft") { n.x = Math.max(0, n.x - STEP); moved(n); e.preventDefault(); }
      else if (e.key === "ArrowRight") { n.x += STEP; moved(n); e.preventDefault(); }
      else if (e.key === "ArrowUp") { n.y = Math.max(0, n.y - STEP); moved(n); e.preventDefault(); }
      else if (e.key === "ArrowDown") { n.y += STEP; moved(n); e.preventDefault(); }
      else if (e.key === "Delete" || e.key === "Backspace") { deleteNode(n.id); e.preventDefault(); }
      else if (e.key === "Enter") {
        const first = inspectorBody.querySelector("input, select");
        if (first) { first.focus(); e.preventDefault(); }
      }
    }
    function moved(n) {
      const card = nodeLayer.querySelector('[data-node="' + n.id + '"]');
      if (card) { card.style.left = n.x + "px"; card.style.top = n.y + "px"; }
      renderEdges();
      renderSpec();
    }
    function onCanvasKey(e) {
      if ((e.key === "Delete" || e.key === "Backspace") && G.selected) {
        if (e.target === canvas) { deleteNode(G.selected); e.preventDefault(); }
      }
    }

    function focusNode(id) {
      const card = nodeLayer.querySelector('[data-node="' + id + '"]');
      if (card) card.focus();
    }

    function nodeParamLabel(n) {
      const p = BLOCKS[n.type].params(n.knobs);
      return p > 0 ? fmt.numCompact(p) + " p" : "—";
    }

    // initial render — empty state visible until a starter is loaded
    renderAll();

    return () => { for (const fn of cleanups) { try { fn(); } catch { /* ignore */ } } };
  },
};

// ── Estimation ────────────────────────────────────────────────────────────────
// computeSpec(G) → {params, quant, bytesPerWeight, fileBytes, vramBytes, hasMtp,
// hasVision, draftHeads}. Transparent transformer arithmetic; clearly an
// estimate (the UI says so). KV-cache headroom is modelled from the largest
// dim/ctx pair so VRAM > file size, the way it really is.
function computeSpec(G) {
  let params = 0;
  let hasMtp = false, hasVision = false, draftHeads = 0;
  let quant = "Q4_K_M";
  let maxDim = 0, maxCtx = 0;
  for (const n of G.nodes) {
    const spec = BLOCKS[n.type];
    params += Math.max(0, spec.params(n.knobs) || 0);
    if (spec.isMtp) { hasMtp = true; draftHeads = Math.max(draftHeads, n.knobs.heads || 1); }
    if (n.type === "vision" || n.type === "patch") hasVision = true;
    if (spec.isQuant) quant = n.knobs.target;
    if (n.knobs.dim) maxDim = Math.max(maxDim, n.knobs.dim);
    if (n.knobs.ctx) maxCtx = Math.max(maxCtx, n.knobs.ctx);
  }
  const bpw = BYTES_PER_WEIGHT[quant] || BYTES_PER_WEIGHT.Q4_K_M;
  const fileBytes = Math.round(params * bpw);
  // KV cache (fp16, 2 tensors) for the modelled context, plus ~12% runtime
  // overhead. A believable "VRAM at the chosen quant" figure.
  const kvBytes = maxCtx && maxDim ? 2 * 2 * maxCtx * maxDim : 0;
  const vramBytes = Math.round((fileBytes + kvBytes) * 1.12);
  return { params, quant, bytesPerWeight: bpw, fileBytes, vramBytes, hasMtp, hasVision, draftHeads };
}

// buildConfig(G, m) → a believable model config object (swappable for a real
// `qwentize` planner output later).
function buildConfig(G, m) {
  const byType = (t) => G.nodes.filter((n) => n.type === t);
  const attn = byType("attn")[0];
  const mlp = byType("mlp")[0];
  const mtp = byType("mtp")[0];
  const out = byType("output")[0] || byType("input")[0];
  const cfg = {
    name: m.hasVision ? "qwen-forge-vl" : "qwen-forge",
    arch: m.hasVision ? "qwen-vl-mtp" : "qwen-mtp",
    modality: m.hasVision ? "vision+text" : "text",
    hidden_size: attn ? attn.knobs.dim : (mlp ? mlp.knobs.dim : 2048),
    n_layers: attn ? attn.knobs.layers : (mlp ? mlp.knobs.layers : 0),
    n_heads: attn ? attn.knobs.heads : null,
    mlp_ratio: mlp ? mlp.knobs.mlpRatio : null,
    vocab_size: out ? out.knobs.vocab : 151936,
    mtp_head: m.hasMtp,
    nextn_predict_layers: m.hasMtp ? m.draftHeads : 0,
    quant: m.quant,
    est_params: m.params,
    est_file_bytes: m.fileBytes,
  };
  if (m.hasVision) {
    const v = byType("vision")[0];
    cfg.vision = v ? { dim: v.knobs.dim, layers: v.knobs.layers, mlp_ratio: v.knobs.mlpRatio } : { enabled: true };
  }
  // strip nulls for a clean card
  for (const k of Object.keys(cfg)) if (cfg[k] === null) delete cfg[k];
  return cfg;
}

// buildCommands(G, m) → the equivalent qwentize invocations. Mirrors the README
// canonical workflow: convert (bakes the head + quantizes), train (head), tune,
// serve. Aspirational, clearly tagged in the UI.
function buildCommands(G, m) {
  const cfg = buildConfig(G, m);
  const cmds = [];
  const base = m.hasVision ? "Qwen/Qwen3.5-VL" : "Qwen/Qwen3.5";
  const out = "~/models/" + cfg.name + "-" + m.quant + ".gguf";
  if (m.hasMtp) {
    // train the NextN head when the design carries one
    cmds.push(
      "qwentize train --host gh200 --base " + base +
      " --heads " + m.draftHeads + " --tokens 2B" + (m.hasVision ? "" : " --vision-off") + " --go",
    );
  }
  cmds.push("qwentize convert ~/models/" + cfg.name + "-hf --quant " + m.quant + " --out " + out);
  cmds.push("qwentize inspect " + out + "   # MTP head: " + (m.hasMtp ? "YES" : "NO"));
  if (m.hasMtp) {
    cmds.push("qwentize tune " + out + "   # find the KMAX/THRESH sweet spot");
  }
  cmds.push("qwentize serve " + out + " --fa");
  return cmds;
}

// ── DOM helpers ─────────────────────────────────────────────────────────────
function gradientDef(id, stops) {
  const lg = makeSvg("linearGradient", { id, x1: "0%", y1: "0%", x2: "100%", y2: "0%" });
  for (const [offset, color] of stops) {
    lg.appendChild(makeSvg("stop", { offset, "stop-color": color }));
  }
  return lg;
}
function makeSvg(tag, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function bigStat(el, valueNode, label, sub) {
  return el("div.v-forge__bigstat",
    valueNode,
    el("span.v-forge__biglbl.text-faint", { text: label }),
    sub ? el("span.v-forge__bigsub.text-faint", { text: sub }) : null,
  );
}

function specRow(el, label, value, tone) {
  return el("div.v-forge__specrow",
    el("span.v-forge__speclbl.text-faint", { text: label }),
    el("span.v-forge__specval.tnum", { class: tone ? "text-" + tone : "text-muted", text: value }),
  );
}

function knobControl(el, kn, value, onChange) {
  const id = "knob-" + kn.key + "-" + Math.random().toString(36).slice(2, 7);
  let input;
  if (kn.type === "select") {
    input = el("select.v-forge__knobselect", {
      id,
      on: { change: (e) => onChange(e.target.value) },
    }, kn.options.map((o) => el("option", { value: o, selected: o === value }, o)));
  } else {
    const step = kn.step || 1;
    input = el("input.v-forge__knobinput.tnum", {
      id, type: "number", value: String(value),
      min: kn.min, max: kn.max, step,
      inputmode: kn.type === "float" ? "decimal" : "numeric",
      on: {
        input: (e) => {
          let v = kn.type === "float" ? parseFloat(e.target.value) : parseInt(e.target.value, 10);
          if (!Number.isFinite(v)) return;
          if (kn.min != null) v = Math.max(kn.min, v);
          if (kn.max != null) v = Math.min(kn.max, v);
          onChange(v);
        },
      },
    });
  }
  return el("div.v-forge__knob",
    el("label.v-forge__knoblabel", { for: id, text: kn.label }),
    input,
  );
}

function copyBtn(el, icon, getText, what, toast) {
  return el("button.v-forge__copy", {
    type: "button",
    aria: { label: "Copy " + what },
    title: "Copy " + what,
    on: {
      click: async () => {
        const text = getText();
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
          } else {
            const ta = document.createElement("textarea");
            ta.value = text; ta.setAttribute("readonly", "");
            ta.style.position = "absolute"; ta.style.left = "-9999px";
            document.body.appendChild(ta); ta.select();
            document.execCommand("copy"); ta.remove();
          }
          toast("Copied " + what + " to clipboard.", "jade");
        } catch {
          toast("Couldn't copy — select and copy manually.", "loss");
        }
      },
    },
  }, icon("copy", { size: 14 }), el("span", { text: "Copy" }));
}

function buildEmptyState(el, icon, loadStarter) {
  const wrap = el("div.v-forge__empty",
    el("div.v-forge__emptyicon", icon("anvil", { size: 40 })),
    el("h3.v-forge__emptytitle", { text: "An empty forge" }),
    el("p.v-forge__emptytext.text-muted", {
      text: "Lay out blocks left→right to design a model — or start from a template " +
        "and reshape it. Every block prices itself into the prospectus.",
    }),
    el("div.v-forge__starters",
      starterBtn(el, icon, "Qwen-MTP starter", STARTERS.qwenMtp.sub, () => loadStarter("qwenMtp"), true),
      starterBtn(el, icon, "Vision-MTP", STARTERS.visionMtp.sub, () => loadStarter("visionMtp"), false),
    ),
  );
  return wrap;
}

function starterBtn(el, icon, title, sub, onClick, primary) {
  return el("button.v-forge__starter", {
    type: "button",
    class: primary ? "is-primary" : "",
    on: { click: onClick },
  },
    el("span.v-forge__startericon", icon(primary ? "spark" : "eye", { size: 18 })),
    el("span.v-forge__starterbody",
      el("span.v-forge__startertitle", { text: title }),
      el("span.v-forge__startersub.text-faint", { text: sub }),
    ),
    el("span.v-forge__starterarrow", { aria: { hidden: "true" }, text: "→" }),
  );
}
