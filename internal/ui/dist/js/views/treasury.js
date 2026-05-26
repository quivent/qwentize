// views/treasury.js — "Treasury": the private vault of appreciating intelligence.
//
// Models are ASSETS. Quant efficiency is yield. A surviving MTP head is a
// yield-bearing instrument. This view presents the owner's models as a museum
// of compute wealth — molten gold over obsidian, restrained, expensive.
//
// Owns ONLY this file + css/treasury.css. Default export shape is frozen
// (DESIGN_SYSTEM.md §5). Vanilla, no deps, offline. DOM built with ctx.el; no
// innerHTML of untrusted text. All valuations / appreciation series are
// SYNTHETIC and labelled `demo` — see SEED below (§10 demo-data rule).
//
// Seed lineage is grounded in config.go `Repos`:
//   base35  Qwen/Qwen3.5-27B                              (HAS the mtp.* head)
//   base36  Qwen/Qwen3.6-27B                              (head-less, vision-language)
//   huihui  huihui-ai/Huihui-Qwen3.5-27B-abliterated      (3.5 lineage)
//   awqmtp  j-a-a-a-y/Qwen3.5-27B-AWQ-4bit-retrained-mtp  (retrained head, AWQ)
// plus a couple of quantized GGUF variants of the head-bearing 3.5 base.

// ── valuation model (clearly synthetic, deterministic, believable) ───────────
//
// We "price" an asset like a yield instrument:
//   value ≈ params × quantEfficiency × tokRate × headPremium
// Bigger weights cost more to make; a leaner quant that holds quality is worth
// more per byte; faster decode is higher yield; a surviving MTP head is the
// prize multiplier. The constants are tuned only so the figures *read* like a
// private vault. Honesty: every value/appreciation is demo data.

const QUANT_EFFICIENCY = {
  fp16: 1.0,        // reference weight quality
  Q8_0: 0.97,
  Q5_K_M: 0.91,
  Q4_K_M: 0.84,
  "AWQ-4bit": 0.86, // activation-aware 4-bit, retrained — holds more than naive Q4
};

const HEAD_PREMIUM = 1.42;   // a surviving NextN/MTP head is yield-bearing
const VALUE_UNIT = 5.2;      // $ scale knob so the vault reads in the low millions

function synthValue(a) {
  const eff = QUANT_EFFICIENCY[a.quant] != null ? QUANT_EFFICIENCY[a.quant] : 0.8;
  const head = a.head ? HEAD_PREMIUM : 1.0;
  // params (B) × quant quality × yield (tok/s, sub-linear) × head premium
  const yield_ = Math.pow(Math.max(1, a.tokPerSec), 0.62);
  return Math.round(a.params * eff * yield_ * head * VALUE_UNIT * 1000);
}

// A gentle 7-day appreciation walk (8 points incl. today), deterministic per
// asset so the vault is stable across reloads. Head-bearing assets trend up
// (the asset that yields, appreciates); head-less drift sideways/soft.
function synthSeries(a) {
  const v = synthValue(a);
  const drift = a.head ? 0.011 : (a.quant === "fp16" ? 0.002 : -0.004);
  // a small deterministic wobble seeded from the id's char codes
  let seed = 0;
  for (const ch of String(a.id)) seed = (seed * 31 + ch.charCodeAt(0)) % 9973;
  const wob = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff) - 0.5; };
  const pts = [];
  let cur = v / (1 + drift * 7);
  for (let i = 0; i < 8; i++) {
    cur = cur * (1 + drift + wob() * 0.018);
    pts.push(Math.round(cur));
  }
  pts[pts.length - 1] = v; // land exactly on today's valuation
  return pts;
}

function change7d(series) {
  if (!series || series.length < 2) return 0;
  const first = series[0], last = series[series.length - 1];
  if (!first) return 0;
  return (last - first) / first;
}

// Synthetic tensor-section composition (FFN / attention / embeddings / MTP head).
// A real `qwentize stats` reports these; here it's believable demo shape.
function synthSections(a) {
  const base = [
    { label: "FFN", value: 62, tone: "gold" },
    { label: "Attention", value: 24, tone: "cyan" },
    { label: "Embeddings", value: 11, tone: "jade" },
  ];
  if (a.head) base.push({ label: "MTP head", value: 3, tone: "gold" });
  return base;
}

// ── SEED — the vault. Clearly synthetic; shaped to swap for a real feed later.
// Each asset: id, name, repo (lineage), base, params(B), quant, bytes (file
// size), head (MTP head survives in the GGUF?), tokPerSec, note.
const SEED = [
  {
    id: "base35-fp16",
    name: "Qwen3.5-27B · base",
    repo: "Qwen/Qwen3.5-27B",
    base: "Qwen3.5-27B",
    params: 27,
    quant: "fp16",
    bytes: 54 * 1024 * 1024 * 1024,
    head: true,
    tokPerSec: 18.4,
    note: "The source of truth. Ships the mtp.* (NextN) head — every yield-bearing GGUF descends from this checkout.",
  },
  {
    id: "base35-q4km",
    name: "Qwen3.5-27B · Q4_K_M",
    repo: "Qwen/Qwen3.5-27B",
    base: "Qwen3.5-27B",
    params: 27,
    quant: "Q4_K_M",
    bytes: Math.round(16.4 * 1024 * 1024 * 1024),
    head: true,
    tokPerSec: 64.2,
    note: "The prize asset. Head survived the convert — block 64 intact, nextn_predict_layers > 0. Fits 24 GB, speculative-decodes hot.",
  },
  {
    id: "base35-q5km",
    name: "Qwen3.5-27B · Q5_K_M",
    repo: "Qwen/Qwen3.5-27B",
    base: "Qwen3.5-27B",
    params: 27,
    quant: "Q5_K_M",
    bytes: Math.round(19.2 * 1024 * 1024 * 1024),
    head: true,
    tokPerSec: 52.8,
    note: "Head-bearing, a touch fatter than Q4_K_M — buys back a sliver of quality at the cost of some yield.",
  },
  {
    id: "awqmtp",
    name: "Qwen3.5-27B · AWQ-4bit retrained-MTP",
    repo: "j-a-a-a-y/Qwen3.5-27B-AWQ-4bit-retrained-mtp",
    base: "Qwen3.5-27B",
    params: 27,
    quant: "AWQ-4bit",
    bytes: Math.round(15.1 * 1024 * 1024 * 1024),
    head: true,
    tokPerSec: 71.5,
    note: "Activation-aware 4-bit with a retrained draft head — the leanest yield-bearing instrument in the vault.",
  },
  {
    id: "huihui",
    name: "Huihui-Qwen3.5-27B · abliterated",
    repo: "huihui-ai/Huihui-Qwen3.5-27B-abliterated",
    base: "Qwen3.5-27B",
    params: 27,
    quant: "Q4_K_M",
    bytes: Math.round(16.6 * 1024 * 1024 * 1024),
    head: false,
    tokPerSec: 41.0,
    note: "Refusal-abliterated 3.5 lineage. Converted head-less — the draft graph aborts at load; serves as plain decode only.",
  },
  {
    id: "base36",
    name: "Qwen3.6-27B · vision-language",
    repo: "Qwen/Qwen3.6-27B",
    base: "Qwen3.6-27B",
    params: 27,
    quant: "Q4_K_M",
    bytes: Math.round(17.8 * 1024 * 1024 * 1024),
    head: false,
    tokPerSec: 38.6,
    note: "Newer, multimodal — but ships no mtp.* tensors. The MTP head is a 3.5 artifact; 3.6 must train one before it can yield.",
  },
];

// Decorate seed with synthetic, demo-only valuation + series + sections.
function buildAssets() {
  return SEED.map((a) => {
    const series = synthSeries(a);
    return {
      ...a,
      value: synthValue(a),
      series,
      change: change7d(series),
      sections: synthSections(a),
    };
  });
}

// Quant tone for the allocation ring + badges.
const QUANT_TONE = {
  fp16: "cyan",
  Q8_0: "cyan",
  Q5_K_M: "jade",
  Q4_K_M: "gold",
  "AWQ-4bit": "gold",
};

// ── view ─────────────────────────────────────────────────────────────────────

export default {
  id: "treasury",
  title: "Treasury",
  icon: "vault",
  nav: true,
  order: 3,

  async mount(root, ctx) {
    const { el, icon, store, toast, fmt, motion, viz } = ctx;
    const cleanups = [];
    const motionOn = (() => { try { return motion?.prefersMotion?.() !== false; } catch { return true; } })();

    const assets = buildAssets();

    // current serving model (highlight the asset that's live)
    let servingModel = store.get("model") || "";

    // ── view state (controls) ──────────────────────────────────────────────
    const ui = { sort: "value", headOnly: false, query: "" };

    // ── shell ────────────────────────────────────────────────────────────────
    const view = el("section.v-treasury", { tabindex: "0", role: "region", aria: { label: "Model Treasury" } });

    // ===== HEADER: portfolio value hero =====================================
    const totalValue = assets.reduce((s, a) => s + a.value, 0);
    // 7d change of the portfolio = weighted change of its assets
    const totalSeries = assets[0].series.map((_, i) =>
      assets.reduce((s, a) => s + (a.series[i] || a.value), 0));
    const portChange = change7d(totalSeries);

    const heroFigure = el("span.v-treasury__hero-figure.tnum", {
      text: fmt.usd(0),
      dataset: { value: "0" },
    });
    const changeTone = portChange >= 0 ? "jade" : "loss";
    const changeBadge = el("span.v-treasury__hero-delta", { class: "text-" + changeTone },
      icon(portChange >= 0 ? "trend-up" : "trend-down", { size: 16 }),
      el("span.tnum", { text: fmt.signedPct(portChange) }),
      el("span.v-treasury__hero-delta-period", { text: "7d" }),
    );

    // allocation ring — segmented by quant type, valued by sum-of-asset-value
    const allocByQuant = new Map();
    for (const a of assets) {
      allocByQuant.set(a.quant, (allocByQuant.get(a.quant) || 0) + a.value);
    }
    const allocSegments = Array.from(allocByQuant.entries())
      .sort((x, y) => y[1] - x[1])
      .map(([quant, value]) => ({ label: quant, value, tone: QUANT_TONE[quant] || "gold" }));
    const allocRing = viz.ring({
      segments: allocSegments,
      center: { value: assets.length, label: "assets" },
      format: (n) => fmt.usdCompact(n),
    });

    const hero = el("header.v-treasury__hero.card",
      el("div.v-treasury__hero-main",
        el("div.v-treasury__crest",
          icon("crown", { size: 18, class: "v-treasury__crest-icon" }),
          el("span.v-treasury__eyebrow", { text: "Portfolio value" }),
          el("span.chip.chip--demo", { text: "demo" }),
        ),
        el("div.v-treasury__hero-figrow", heroFigure, changeBadge),
        el("p.v-treasury__hero-sub.text-muted", {
          text: "Your models, valued as appreciating assets — quant efficiency is yield, a surviving MTP head bears interest.",
        }),
      ),
      el("div.v-treasury__hero-alloc",
        el("span.v-treasury__alloc-title", { text: "Allocation by quant" }),
        allocRing,
      ),
    );

    // ===== CONTROLS ==========================================================
    const search = el("input.v-treasury__search", {
      type: "search",
      placeholder: "Search assets…",
      aria: { label: "Search assets" },
      autocomplete: "off",
      spellcheck: "false",
    });
    cleanups.push(addListener(search, "input", () => { ui.query = search.value.trim().toLowerCase(); renderGrid(); }));

    const sortSelect = el("select.v-treasury__select", { aria: { label: "Sort assets" } },
      el("option", { value: "value", text: "Sort · value" }),
      el("option", { value: "size", text: "Sort · file size" }),
      el("option", { value: "tps", text: "Sort · tok/s" }),
      el("option", { value: "name", text: "Sort · name" }),
    );
    cleanups.push(addListener(sortSelect, "change", () => { ui.sort = sortSelect.value; renderGrid(); }));

    const headToggle = el("button.v-treasury__toggle", {
      type: "button",
      aria: { pressed: "false", label: "Show yield-bearing (MTP head) assets only" },
    },
      icon("ingot", { size: 15 }),
      el("span", { text: "Yield-bearing only" }),
    );
    cleanups.push(addListener(headToggle, "click", () => {
      ui.headOnly = !ui.headOnly;
      headToggle.classList.toggle("is-on", ui.headOnly);
      headToggle.setAttribute("aria-pressed", String(ui.headOnly));
      renderGrid();
    }));

    const controls = el("div.v-treasury__controls",
      el("div.v-treasury__search-wrap",
        icon("search", { size: 16, class: "v-treasury__search-icon" }),
        search,
      ),
      el("div.v-treasury__controls-right", headToggle, sortSelect),
    );

    // ===== ASSET GRID ========================================================
    const grid = el("div.v-treasury__grid", { aria: { label: "Asset grid", live: "polite" } });

    // the highest-value head-bearing asset gets the shimmer treatment
    const prizeId = assets
      .filter((a) => a.head)
      .sort((x, y) => y.value - x.value)
      .map((a) => a.id)[0] || null;

    let shimmerStop = null;

    function visibleAssets() {
      let list = assets.slice();
      if (ui.headOnly) list = list.filter((a) => a.head);
      if (ui.query) {
        list = list.filter((a) =>
          (a.name + " " + a.repo + " " + a.quant + " " + a.base).toLowerCase().includes(ui.query));
      }
      const cmp = {
        value: (x, y) => y.value - x.value,
        size: (x, y) => y.bytes - x.bytes,
        tps: (x, y) => y.tokPerSec - x.tokPerSec,
        name: (x, y) => x.name.localeCompare(y.name),
      }[ui.sort] || ((x, y) => y.value - x.value);
      return list.sort(cmp);
    }

    function renderGrid() {
      if (shimmerStop) { shimmerStop(); shimmerStop = null; }
      clearNode(grid);
      const list = visibleAssets();
      if (!list.length) {
        grid.appendChild(el("div.v-treasury__empty.surface",
          icon("vault", { size: 28, class: "v-treasury__empty-icon" }),
          el("p", { text: "No assets match this filter." }),
        ));
        return;
      }
      const cards = list.map((a) => assetCard(a));
      for (const c of cards) grid.appendChild(c);

      // reveal cascade (gated by reduced-motion inside motion lib)
      try { motion?.stagger?.(cards, (n) => motion.enter(n), { delay: 50 }); } catch {}

      // shimmer the prize asset (highest-value, head-bearing), if visible
      if (motionOn && prizeId) {
        const prizeCard = cards[list.findIndex((a) => a.id === prizeId)];
        if (prizeCard) {
          try { shimmerStop = motion.shimmer(prizeCard); } catch {}
          cleanups.push(() => { if (shimmerStop) { shimmerStop(); shimmerStop = null; } });
        }
      }
    }

    function assetCard(a) {
      const isServing = servingModel && (servingModel === a.id || servingModel === a.repo || servingModel === a.name);
      const card = el("article.v-treasury__card.card", {
        class: a.head ? "is-yield" : "is-flat",
        tabindex: "0",
        role: "button",
        aria: { label: `${a.name}, valued ${fmt.usd(a.value)} (demo). Open details.` },
      });
      if (a.id === prizeId) card.classList.add("is-prize");
      if (isServing) card.classList.add("is-serving");

      // head badge
      const headBadge = a.head
        ? el("span.chip.chip--gold.v-treasury__head", icon("ingot", { size: 13 }), el("span", { text: "Yield-bearing" }))
        : el("span.chip.v-treasury__head.v-treasury__head--off", icon("layers", { size: 13 }), el("span", { text: "Head-less" }));

      // top row: name + serving marker
      const titleRow = el("div.v-treasury__card-top",
        el("h3.v-treasury__card-name", { text: a.name }),
        isServing ? el("span.chip.chip--cyan.v-treasury__serving", icon("bolt", { size: 12 }), el("span", { text: "Serving" })) : null,
      );

      // lineage + spec line
      const meta = el("div.v-treasury__card-meta",
        el("span.v-treasury__lineage", icon("branch", { size: 13 }), el("span.mono", { text: a.repo })),
      );

      const specs = el("dl.v-treasury__specs",
        specPair("Params", a.params + "B"),
        specPair("Quant", a.quant, QUANT_TONE[a.quant]),
        specPair("Size", fmt.bytes(a.bytes)),
        specPair("Yield", fmt.rate(a.tokPerSec)),
      );

      // valuation block (DEMO) + sparkline
      const changeTone = a.change >= 0 ? "jade" : "loss";
      const spark = viz.sparkline(a.series, {
        tone: a.change >= 0 ? "jade" : "loss",
        height: 34, width: 132, fill: true,
        format: (n) => fmt.usdCompact(n),
      });
      const valBlock = el("div.v-treasury__valuation",
        el("div.v-treasury__val-head",
          el("span.v-treasury__val-label", { text: "Valuation" }),
          el("span.chip.chip--demo", { text: "demo" }),
        ),
        el("div.v-treasury__val-figrow",
          el("span.v-treasury__val-figure.tnum", { text: fmt.usd(a.value) }),
          el("span.v-treasury__val-delta", { class: "text-" + changeTone },
            icon(a.change >= 0 ? "trend-up" : "trend-down", { size: 13 }),
            el("span.tnum", { text: fmt.signedPct(a.change) }),
          ),
        ),
        el("div.v-treasury__spark", spark),
      );

      const body = el("div.v-treasury__card-body",
        titleRow,
        meta,
        headBadge,
        specs,
        valBlock,
      );
      card.appendChild(body);

      const open = () => openDrawer(a);
      cleanups.push(addListener(card, "click", open));
      cleanups.push(addListener(card, "keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
      }));
      return card;
    }

    function specPair(label, value, tone) {
      return el("div.v-treasury__spec",
        el("dt.v-treasury__spec-label", { text: label }),
        el("dd.v-treasury__spec-value.tnum", { class: tone ? "text-" + tone : null, text: value }),
      );
    }

    // ===== DETAIL DRAWER =====================================================
    const drawerPanel = el("aside.v-treasury__drawer", {
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Asset detail",
      tabindex: "-1",
    });
    const scrim = el("div.v-treasury__scrim", { aria: { hidden: "true" } });
    const drawerWrap = el("div.v-treasury__drawer-wrap", { hidden: "" }, scrim, drawerPanel);

    let drawerOpen = false;
    let lastFocus = null;

    function closeDrawer() {
      if (!drawerOpen) return;
      drawerOpen = false;
      drawerWrap.classList.remove("is-open");
      drawerWrap.setAttribute("hidden", "");
      clearNode(drawerPanel);
      if (lastFocus && typeof lastFocus.focus === "function") { try { lastFocus.focus(); } catch {} }
    }

    function openDrawer(a) {
      lastFocus = document.activeElement;
      drawerOpen = true;
      clearNode(drawerPanel);

      const isServing = servingModel && (servingModel === a.id || servingModel === a.repo || servingModel === a.name);
      const changeTone = a.change >= 0 ? "jade" : "loss";

      const closeBtn = el("button.v-treasury__drawer-close.btn.btn--ghost", {
        type: "button", aria: { label: "Close detail" },
      }, icon("close", { size: 18 }));
      cleanups.push(addListener(closeBtn, "click", closeDrawer));

      // composition ring (synthetic tensor sections)
      const compRing = viz.ring({
        segments: a.sections,
        center: { value: a.params, label: "B params" },
        format: (n) => n + "%",
      });

      const drawerSpark = viz.sparkline(a.series, {
        tone: a.change >= 0 ? "jade" : "loss",
        height: 44, width: 240, fill: true,
        format: (n) => fmt.usdCompact(n),
      });

      const setServingBtn = el("button.v-treasury__set-serving.btn.btn--gold", {
        type: "button",
        disabled: isServing ? "" : null,
      },
        icon("bolt", { size: 16 }),
        el("span", { text: isServing ? "Currently serving" : "Set as serving model" }),
      );
      cleanups.push(addListener(setServingBtn, "click", () => {
        servingModel = a.id;
        store.set("model", a.id);
        try { toast(`${a.name} set as serving model`, "gold"); } catch {}
        // reflect immediately
        setServingBtn.setAttribute("disabled", "");
        clearNode(setServingBtn);
        setServingBtn.appendChild(icon("bolt", { size: 16 }));
        setServingBtn.appendChild(el("span", { text: "Currently serving" }));
        renderGrid();
      }));

      const panelInner = el("div.v-treasury__drawer-inner",
        el("div.v-treasury__drawer-head",
          el("div.v-treasury__drawer-titlewrap",
            el("h2.v-treasury__drawer-title", { text: a.name }),
            el("div.v-treasury__drawer-badges",
              a.head
                ? el("span.chip.chip--gold", icon("ingot", { size: 13 }), el("span", { text: "Yield-bearing" }))
                : el("span.chip.v-treasury__head--off", icon("layers", { size: 13 }), el("span", { text: "Head-less" })),
              el("span.chip", { class: "chip--" + (QUANT_TONE[a.quant] || "gold"), text: a.quant }),
              isServing ? el("span.chip.chip--cyan", icon("bolt", { size: 12 }), el("span", { text: "Serving" })) : null,
            ),
          ),
          closeBtn,
        ),

        // valuation strip (DEMO)
        el("div.v-treasury__drawer-val",
          el("div.v-treasury__drawer-valhead",
            el("span.v-treasury__val-label", { text: "Valuation" }),
            el("span.chip.chip--demo", { text: "demo" }),
          ),
          el("div.v-treasury__val-figrow",
            el("span.v-treasury__drawer-figure.tnum", { text: fmt.usd(a.value) }),
            el("span.v-treasury__val-delta", { class: "text-" + changeTone },
              icon(a.change >= 0 ? "trend-up" : "trend-down", { size: 14 }),
              el("span.tnum", { text: fmt.signedPct(a.change) }),
              el("span.v-treasury__hero-delta-period", { text: "7d" }),
            ),
          ),
          el("div.v-treasury__drawer-spark", drawerSpark),
        ),

        // composition ring
        el("div.v-treasury__drawer-comp",
          el("span.v-treasury__alloc-title", { text: "Tensor composition" }),
          el("span.chip.chip--demo", { text: "demo" }),
          el("div.v-treasury__comp-ring", compRing),
        ),

        // spec table
        el("dl.v-treasury__drawer-specs",
          drawerSpec("Base lineage", a.base),
          drawerSpec("Repository", a.repo, true),
          drawerSpec("Parameters", a.params + "B"),
          drawerSpec("Quantization", a.quant),
          drawerSpec("File size", fmt.bytes(a.bytes)),
          drawerSpec("Decode yield", fmt.rate(a.tokPerSec)),
          drawerSpec("MTP head", a.head ? "Present (block 64, NextN)" : "Stripped on convert"),
        ),

        // lineage note
        el("div.v-treasury__note.surface",
          icon("info", { size: 15, class: "v-treasury__note-icon" }),
          el("p", { text: a.note }),
        ),

        setServingBtn,
      );

      drawerPanel.appendChild(panelInner);
      drawerWrap.removeAttribute("hidden");
      // force reflow so the slide-in transition runs
      void drawerPanel.offsetWidth;
      drawerWrap.classList.add("is-open");
      try { drawerPanel.focus(); } catch {}
    }

    function drawerSpec(label, value, mono) {
      return el("div.v-treasury__drawer-spec",
        el("dt", { class: "v-treasury__spec-label", text: label }),
        el("dd", { class: "v-treasury__drawer-spec-value" + (mono ? " mono" : ""), text: value }),
      );
    }

    cleanups.push(addListener(scrim, "click", closeDrawer));
    cleanups.push(addListener(document, "keydown", (e) => {
      if (e.key === "Escape" && drawerOpen) { e.preventDefault(); closeDrawer(); }
    }));

    // ── assemble ─────────────────────────────────────────────────────────────
    view.appendChild(hero);
    view.appendChild(controls);
    view.appendChild(grid);
    view.appendChild(drawerWrap);
    root.appendChild(view);

    // initial paint
    renderGrid();

    // hero number — count up the portfolio value
    try {
      motion?.countUp?.(heroFigure, totalValue, (n) => fmt.usd(Math.round(n)));
    } catch {
      heroFigure.textContent = fmt.usd(totalValue);
    }
    if (!motionOn) heroFigure.textContent = fmt.usd(totalValue);

    // keep the serving highlight in sync if another view changes it
    cleanups.push(store.subscribe("model", (m) => {
      if (m === servingModel) return;
      servingModel = m || "";
      renderGrid();
    }));

    // ── cleanup ────────────────────────────────────────────────────────────
    return () => {
      if (shimmerStop) { try { shimmerStop(); } catch {} }
      try { allocRing.destroy?.(); } catch {}
      for (const fn of cleanups) { try { fn(); } catch {} }
    };
  },
};

// ── local DOM helpers (no innerHTML; pure additive) ──────────────────────────
function addListener(node, ev, fn, opts) {
  node.addEventListener(ev, fn, opts);
  return () => node.removeEventListener(ev, fn, opts);
}
function clearNode(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
