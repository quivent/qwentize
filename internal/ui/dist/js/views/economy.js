// views/economy.js — "Mint": the token economy of qwentize.
//
// This is the heart of the compute-economy: TOKENS ARE CURRENCY, a faster
// decoder is YIELD. The MINT view accounts the live session in dollars and —
// the star metric — the dollars *realized* by MTP speculative decoding (drafted
// tokens that landed for free, verified behind). Molten gold over obsidian:
// wealth as compute, compute as freedom. Restraint is the luxury.
//
// Owns ONLY this file + css/economy.css. Default export shape is FROZEN
// (DESIGN_SYSTEM.md §5). ALSO exports mountHud(el, ctx) — the shell's dock
// dynamically imports it for the always-visible ticker.
//
// SESSION-USAGE CONTRACT (§7): the services layer is the SOLE WRITER of
// store.session = {tokensIn,tokensOut,costUsd,savedUsd,tokPerSec,requests}.
// We only READ it (subscribe). Pricing lives in store.pricing =
// {inUsdPerMTok,outUsdPerMTok,gpuUsdPerHr} — we MAY WRITE pricing (the editor
// below; it persists via the store). Vanilla, no deps, offline; DOM via ctx.el;
// no innerHTML of untrusted text. All projections / the cost-over-time stream
// are SYNTHETIC and labelled `demo` (§10).

// ── pricing presets (clearly labelled, swap-friendly) ───────────────────────
// "frontier API" mirrors a typical hosted large-model price; "self-hosted ≈ $0"
// is the qwentize thesis — once you own the weights and the GPU is paid for,
// the marginal token is nearly free, so the API price IS your realized saving.
const PRICING_PRESETS = {
  frontier: { label: "Frontier API", inUsdPerMTok: 3.0, outUsdPerMTok: 15.0, gpuUsdPerHr: 0.0 },
  selfhosted: { label: "Self-hosted ≈ $0", inUsdPerMTok: 0.0, outUsdPerMTok: 0.0, gpuUsdPerHr: 2.5 },
};

// Assumed steady decode rate when the session has none yet, only for the
// burn-rate projections (so the cards read as believable demo figures).
const ASSUMED_TOKPERSEC = 60;
// Fraction of throughput that is *output* tokens in the steady-state assumption
// used by the projections (real spend tracks store.session, not this).
const STEADY_OUT_FRACTION = 0.78;

export default {
  id: "economy",
  title: "Mint",
  icon: "coin",
  nav: true,
  order: 2,

  async mount(root, ctx) {
    const { el, icon, store, toast, fmt, motion, viz } = ctx;
    const cleanups = [];
    const motionOn = (() => { try { return motion?.prefersMotion?.() !== false; } catch { return true; } })();

    const view = el("section.v-economy", { aria: { label: "Mint — token economy" } });

    // ── live state mirrors (services writes session; we write pricing) ─────────
    let session = readSession(store);
    let pricing = readPricing(store);

    // Whether accounting is "real": pricing has been set AND there is traffic.
    const hasPricing = () => (pricing.inUsdPerMTok > 0 || pricing.outUsdPerMTok > 0);
    const hasTraffic = () => (session.tokensIn > 0 || session.tokensOut > 0 || session.requests > 0);
    const isDemo = () => !hasPricing() || !hasTraffic();

    // ===== HERO ===============================================================
    // Three big gold readouts: session cost, tokens in/out, and the STAR —
    // dollars saved by MTP speculative decoding (jade, shimmering).
    const costFigure = el("span.v-economy__hero-figure.tnum", { text: fmt.usd(0), dataset: { value: "0" } });
    const costDemoChip = el("span.chip.chip--demo", { text: "demo" });

    const tokInFigure = el("span.v-economy__stat-figure.tnum", { text: "0", dataset: { value: "0" } });
    const tokOutFigure = el("span.v-economy__stat-figure.tnum", { text: "0", dataset: { value: "0" } });
    const tpsFigure = el("span.v-economy__stat-figure.tnum", { text: "0", dataset: { value: "0" } });
    const reqFigure = el("span.v-economy__stat-figure.tnum", { text: "0", dataset: { value: "0" } });

    // STAR metric — realized yield from MTP speculative decoding.
    const savedFigure = el("span.v-economy__yield-figure.tnum", { text: fmt.usd(0), dataset: { value: "0" } });
    const savedPctFigure = el("span.v-economy__yield-pct.tnum", { text: "—" });
    const yieldCard = el("article.v-economy__yield.card",
      { aria: { label: "Realized yield from MTP speculative decoding" } });

    const hero = el("header.v-economy__hero",
      // primary: session cost
      el("article.v-economy__cost.card",
        el("div.v-economy__crest",
          icon("coin", { size: 18, class: "v-economy__crest-icon" }),
          el("span.v-economy__eyebrow", { text: "Session spend" }),
          costDemoChip,
        ),
        el("div.v-economy__hero-figrow", costFigure),
        el("p.v-economy__hero-sub.text-muted", {
          text: "What this session would cost at your current pricing — tokens are currency.",
        }),
        el("div.v-economy__stats",
          statBlock("Tokens in", tokInFigure, "arrow"),
          statBlock("Tokens out", tokOutFigure, "send"),
          statBlock("Decode yield", tpsFigure, "bolt", "tok/s"),
          statBlock("Requests", reqFigure, "flow"),
        ),
      ),
      // star: MTP saving
      buildYieldCard(),
    );

    function statBlock(label, figureEl, iconId, unit) {
      return el("div.v-economy__stat",
        el("span.v-economy__stat-label",
          icon(iconId, { size: 13, class: "v-economy__stat-icon" }),
          el("span", { text: label }),
        ),
        el("div.v-economy__stat-figrow",
          figureEl,
          unit ? el("span.v-economy__stat-unit", { text: unit }) : null,
        ),
      );
    }

    function buildYieldCard() {
      yieldCard.appendChild(
        el("div.v-economy__crest",
          icon("sparkles", { size: 18, class: "v-economy__yield-crest-icon" }),
          el("span.v-economy__eyebrow.v-economy__eyebrow--jade", { text: "Saved by MTP speculative decoding" }),
        ),
      );
      yieldCard.appendChild(
        el("div.v-economy__yield-figrow",
          savedFigure,
          el("span.v-economy__yield-delta",
            icon("trend-up", { size: 16 }),
            savedPctFigure,
          ),
        ),
      );
      yieldCard.appendChild(
        el("p.v-economy__yield-sub", {
          text: "Drafted tokens that landed for free — fire ahead, verify behind. A faster decoder is realized yield.",
        }),
      );
      return yieldCard;
    }

    // shimmer the yield card when it carries real, positive yield.
    let yieldShimmerStop = null;
    function refreshYieldShimmer() {
      const live = !isDemo() && session.savedUsd > 0;
      if (live && !yieldShimmerStop) {
        try { yieldShimmerStop = motion.shimmer(yieldCard); } catch {}
        yieldCard.classList.add("is-live");
      } else if (!live && yieldShimmerStop) {
        try { yieldShimmerStop(); } catch {}
        yieldShimmerStop = null;
        yieldCard.classList.remove("is-live");
      }
    }

    // ===== WEALTH-FLOW (tokens → value → savings) =============================
    const flowFigure = viz.flow({
      ...flowData(session, pricing),
      width: 460, height: 200,
      format: (n) => fmt.usdCompact(n),
    });
    const flowPanel = el("section.v-economy__panel.card",
      panelHead("Wealth flow", "scales",
        "Tokens become value; MTP yield returns to the treasury.",
        el("span.chip.chip--demo.v-economy__flow-demo", { text: "demo" })),
      el("div.v-economy__flow", flowFigure),
    );

    // ===== COST-OVER-TIME (synthetic rolling stream) ==========================
    const streamSeries = synthStream(session, pricing);
    const streamFigure = viz.stream(streamSeries, {
      width: 460, height: 130,
      baseline: "zero",
      format: (n) => fmt.usdCompact(n),
    });
    const streamPanel = el("section.v-economy__panel.card",
      panelHead("Cost over time", "spark",
        "A synthetic rolling view — input vs output spend, last 24 intervals.",
        el("span.chip.chip--demo", { text: "demo" })),
      el("div.v-economy__legend",
        legendDot("jade", "Input"),
        legendDot("gold", "Output"),
      ),
      el("div.v-economy__stream", streamFigure),
    );

    // ===== BURN-RATE PROJECTIONS =============================================
    const burnHourly = burnFigure();
    const burnDaily = burnFigure();
    const burnMonthly = burnFigure();
    const burnRateNote = el("span.v-economy__burn-note.text-faint", { text: "" });
    const burnPanel = el("section.v-economy__panel.card",
      panelHead("Burn-rate projection", "clock",
        "Steady-state spend at the current rate and pricing.",
        el("span.chip.chip--demo", { text: "demo" })),
      el("div.v-economy__burn-grid",
        burnCard("Hourly", burnHourly, "per hour"),
        burnCard("Daily", burnDaily, "per 24h"),
        burnCard("Monthly", burnMonthly, "per 30d"),
      ),
      el("p.v-economy__burn-foot.text-faint", burnRateNote),
    );

    function burnFigure() {
      return el("span.v-economy__burn-figure.tnum", { text: fmt.usd(0), dataset: { value: "0" } });
    }
    function burnCard(label, figEl, sub) {
      return el("div.v-economy__burn-card.surface",
        el("span.v-economy__burn-label", { text: label }),
        figEl,
        el("span.v-economy__burn-sub", { text: sub }),
      );
    }

    // ===== PRICING EDITOR =====================================================
    const inInput = priceInput("inUsdPerMTok", pricing.inUsdPerMTok, "Input price, USD per million tokens");
    const outInput = priceInput("outUsdPerMTok", pricing.outUsdPerMTok, "Output price, USD per million tokens");
    const gpuInput = priceInput("gpuUsdPerHr", pricing.gpuUsdPerHr, "GPU cost, USD per hour");

    const presetFrontier = presetBtn("frontier");
    const presetSelf = presetBtn("selfhosted");

    const pricingPanel = el("section.v-economy__panel.card",
      panelHead("Pricing", "settings",
        "Set the price of a token. Saved locally and shared across views.", null),
      el("div.v-economy__price-grid",
        priceField("Input", inInput, "$ / M tok"),
        priceField("Output", outInput, "$ / M tok"),
        priceField("GPU", gpuInput, "$ / hr"),
      ),
      el("div.v-economy__presets",
        el("span.v-economy__presets-label.text-faint", { text: "Presets" }),
        presetFrontier,
        presetSelf,
      ),
    );

    function priceField(label, inputEl, suffix) {
      const id = inputEl.id;
      return el("div.v-economy__price-field",
        el("label.v-economy__price-label", { for: id, text: label }),
        el("div.v-economy__price-input-wrap",
          el("span.v-economy__price-prefix", { text: "$" }),
          inputEl,
          el("span.v-economy__price-suffix", { text: suffix }),
        ),
      );
    }

    function priceInput(key, value, ariaLabel) {
      const input = el("input.v-economy__price-input.tnum", {
        id: "ec-price-" + key,
        type: "number",
        min: "0",
        step: "0.01",
        inputmode: "decimal",
        value: String(value),
        autocomplete: "off",
        aria: { label: ariaLabel },
      });
      const commit = () => {
        const n = parseFloat(input.value);
        const next = Number.isFinite(n) && n >= 0 ? n : 0;
        input.value = String(next);
        if (pricing[key] === next) return;
        const updated = { ...pricing, [key]: next };
        store.set("pricing", updated); // persisted; subscription below re-renders
      };
      cleanups.push(addListener(input, "change", commit));
      cleanups.push(addListener(input, "blur", commit));
      return input;
    }

    function presetBtn(presetKey) {
      const p = PRICING_PRESETS[presetKey];
      const btn = el("button.btn.btn--ghost.v-economy__preset", {
        type: "button",
        aria: { label: "Apply preset: " + p.label },
      }, icon(presetKey === "frontier" ? "scales" : "gpu", { size: 14 }), el("span", { text: p.label }));
      cleanups.push(addListener(btn, "click", () => {
        store.set("pricing", { inUsdPerMTok: p.inUsdPerMTok, outUsdPerMTok: p.outUsdPerMTok, gpuUsdPerHr: p.gpuUsdPerHr });
        try { toast(p.label + " pricing applied", "gold"); } catch {}
      }));
      return btn;
    }

    // ===== EXPLAINER (honesty when synthetic / zero) =========================
    const explainer = el("aside.v-economy__explainer.surface", { aria: { live: "polite" } },
      icon("info", { size: 16, class: "v-economy__explainer-icon" }),
      el("p.v-economy__explainer-text", { text: "" }),
    );
    const explainerText = explainer.querySelector(".v-economy__explainer-text");

    function refreshExplainer() {
      let msg;
      if (!hasPricing() && !hasTraffic()) {
        msg = "No pricing set and no traffic yet — every figure here is illustrative demo data. Set a price below (try a preset) and send a chat to mint real numbers.";
      } else if (!hasPricing()) {
        msg = "Traffic is real, but pricing is $0 — so cost and yield read as zero. Pick a pricing preset to value your tokens.";
      } else if (!hasTraffic()) {
        msg = "Pricing is set, but no tokens have flowed this session yet. Projections below are illustrative until you send a request.";
      } else {
        msg = "Live accounting: figures track this session at your pricing. MTP yield is the spend avoided by tokens drafted and accepted for free.";
      }
      explainerText.textContent = msg;
      explainer.classList.toggle("is-demo", isDemo());
    }

    // ── shared small builders ────────────────────────────────────────────────
    function panelHead(titleText, iconId, subText, chip) {
      return el("div.v-economy__panel-head",
        el("div.v-economy__panel-titlewrap",
          icon(iconId, { size: 16, class: "v-economy__panel-icon" }),
          el("h2.v-economy__panel-title", { text: titleText }),
          chip || null,
        ),
        subText ? el("p.v-economy__panel-sub.text-muted", { text: subText }) : null,
      );
    }
    function legendDot(tone, label) {
      return el("span.v-economy__legend-item",
        el("span.v-economy__legend-dot", { class: "is-" + tone }),
        el("span.v-economy__legend-label", { text: label }),
      );
    }

    // ===== RENDER / SYNC ======================================================
    function renderFigures() {
      const usd = (n) => fmt.usd(Math.round(n * 1e6) / 1e6);
      try { motion.countUp(costFigure, session.costUsd, usd); } catch { costFigure.textContent = fmt.usd(session.costUsd); }
      try { motion.countUp(tokInFigure, session.tokensIn, (n) => fmt.num(Math.round(n))); } catch { tokInFigure.textContent = fmt.num(session.tokensIn); }
      try { motion.countUp(tokOutFigure, session.tokensOut, (n) => fmt.num(Math.round(n))); } catch { tokOutFigure.textContent = fmt.num(session.tokensOut); }
      try { motion.countUp(tpsFigure, session.tokPerSec, (n) => n.toFixed(1)); } catch { tpsFigure.textContent = session.tokPerSec.toFixed(1); }
      try { motion.countUp(reqFigure, session.requests, (n) => fmt.num(Math.round(n))); } catch { reqFigure.textContent = fmt.num(session.requests); }

      // STAR — savedUsd + % of (what it would have cost without MTP).
      const wouldHaveCost = session.costUsd + session.savedUsd;
      const savedPct = wouldHaveCost > 0 ? session.savedUsd / wouldHaveCost : 0;
      try { motion.countUp(savedFigure, session.savedUsd, usd); } catch { savedFigure.textContent = fmt.usd(session.savedUsd); }
      savedPctFigure.textContent = fmt.pct(savedPct);

      costDemoChip.style.display = isDemo() ? "" : "none";
    }

    function renderProjections() {
      // Steady-state: blended $/token at current pricing, applied to an assumed
      // (or live) decode rate. Output dominates throughput in the assumption.
      const tps = session.tokPerSec > 0 ? session.tokPerSec : ASSUMED_TOKPERSEC;
      const outPerSec = tps * STEADY_OUT_FRACTION;
      const inPerSec = tps * (1 - STEADY_OUT_FRACTION);
      const usdPerSec =
        (outPerSec * pricing.outUsdPerMTok + inPerSec * pricing.inUsdPerMTok) / 1e6;
      const gpuPerSec = (pricing.gpuUsdPerHr || 0) / 3600;
      const perSec = usdPerSec + gpuPerSec;

      const hourly = perSec * 3600;
      const daily = hourly * 24;
      const monthly = daily * 30;
      try { motion.countUp(burnHourly, hourly, (n) => fmt.usd(n)); } catch { burnHourly.textContent = fmt.usd(hourly); }
      try { motion.countUp(burnDaily, daily, (n) => fmt.usd(n)); } catch { burnDaily.textContent = fmt.usd(daily); }
      try { motion.countUp(burnMonthly, monthly, (n) => fmt.usd(n)); } catch { burnMonthly.textContent = fmt.usd(monthly); }

      burnRateNote.textContent =
        `Assuming ${fmt.rate(tps)}${session.tokPerSec > 0 ? "" : " (assumed)"}` +
        (pricing.gpuUsdPerHr > 0 ? ` + ${fmt.usd(pricing.gpuUsdPerHr)}/hr GPU` : "") + ".";
    }

    function renderViz() {
      try { flowFigure.update(flowData(session, pricing)); } catch {}
      try { streamFigure.update(synthStream(session, pricing)); } catch {}
    }

    function renderAll() {
      renderFigures();
      renderProjections();
      renderViz();
      refreshExplainer();
      refreshYieldShimmer();
    }

    // ── subscriptions — services owns session; pricing may change anywhere ────
    cleanups.push(store.subscribe("session", (s) => {
      session = normSession(s);
      renderAll();
    }));
    cleanups.push(store.subscribe("pricing", (p) => {
      pricing = normPricing(p);
      // reflect into the editor inputs without clobbering an active edit
      if (document.activeElement !== inInput) inInput.value = String(pricing.inUsdPerMTok);
      if (document.activeElement !== outInput) outInput.value = String(pricing.outUsdPerMTok);
      if (document.activeElement !== gpuInput) gpuInput.value = String(pricing.gpuUsdPerHr);
      renderAll();
    }));

    // ── assemble ──────────────────────────────────────────────────────────────
    view.appendChild(hero);
    view.appendChild(explainer);
    const grid = el("div.v-economy__grid", flowPanel, streamPanel, burnPanel, pricingPanel);
    view.appendChild(grid);
    root.appendChild(view);

    // reveal cascade (gated inside motion lib)
    try { motion?.stagger?.([hero, explainer, flowPanel, streamPanel, burnPanel, pricingPanel], (n) => motion.enter(n), { delay: 50 }); } catch {}

    // ── cleanup ────────────────────────────────────────────────────────────────
    return () => {
      if (yieldShimmerStop) { try { yieldShimmerStop(); } catch {} }
      try { flowFigure.destroy?.(); } catch {}
      try { streamFigure.destroy?.(); } catch {}
      for (const fn of cleanups) { try { fn(); } catch {} }
    };
  },
};

// ── HUD — compact, always-visible dock ticker ───────────────────────────────
// Mounted by the shell into #dock-hud. Live tok/s, session spend, MTP saving %.
// Scoped under .c-hud. Subscribes to store.session; returns a cleanup fn.
export function mountHud(elRoot, ctx) {
  const { el, icon, store, fmt, motion } = ctx;
  if (!elRoot) return () => {};
  const cleanups = [];

  let session = readSession(store);

  const tps = el("span.c-hud__figure.tnum", { text: "0", dataset: { value: "0" } });
  const spend = el("span.c-hud__figure.tnum", { text: fmt.usd(0), dataset: { value: "0" } });
  const savedPct = el("span.c-hud__figure.tnum", { text: "—" });

  const hud = el("div.c-hud", { aria: { label: "Live token economy ticker", live: "polite" } },
    hudRow("bolt", "cyan", "tok/s", tps, ""),
    el("div.c-hud__sep"),
    hudRow("coin", "gold", "spend", spend, ""),
    el("div.c-hud__sep"),
    hudRow("sparkles", "jade", "MTP saved", savedPct, ""),
  );

  function hudRow(iconId, tone, label, figEl) {
    return el("div.c-hud__row", { class: "is-" + tone },
      icon(iconId, { size: 14, class: "c-hud__icon" }),
      el("div.c-hud__cell",
        el("span.c-hud__label", { text: label }),
        figEl,
      ),
    );
  }

  function render() {
    try { motion.countUp(tps, session.tokPerSec, (n) => n.toFixed(1)); } catch { tps.textContent = session.tokPerSec.toFixed(1); }
    try { motion.countUp(spend, session.costUsd, (n) => fmt.usd(Math.round(n * 1e6) / 1e6)); } catch { spend.textContent = fmt.usd(session.costUsd); }
    const wouldHaveCost = session.costUsd + session.savedUsd;
    const pct = wouldHaveCost > 0 ? session.savedUsd / wouldHaveCost : 0;
    savedPct.textContent = wouldHaveCost > 0 ? fmt.pct(pct) : "—";
  }

  cleanups.push(store.subscribe("session", (s) => { session = normSession(s); render(); }));

  elRoot.appendChild(hud);

  return () => {
    for (const fn of cleanups) { try { fn(); } catch {} }
    try { elRoot.removeChild(hud); } catch {}
  };
}

// ── data shaping ────────────────────────────────────────────────────────────

function normSession(s) {
  s = s || {};
  return {
    tokensIn: num(s.tokensIn),
    tokensOut: num(s.tokensOut),
    costUsd: num(s.costUsd),
    savedUsd: num(s.savedUsd),
    tokPerSec: num(s.tokPerSec),
    requests: num(s.requests),
  };
}
function normPricing(p) {
  p = p || {};
  return {
    inUsdPerMTok: num(p.inUsdPerMTok),
    outUsdPerMTok: num(p.outUsdPerMTok),
    gpuUsdPerHr: num(p.gpuUsdPerHr),
  };
}
function readSession(store) { return normSession(store.get("session")); }
function readPricing(store) { return normPricing(store.get("pricing")); }
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

// Wealth flow: tokens (in + out) → value (cost) → savings (MTP yield).
// When everything is zero we feed gentle demo magnitudes so the ribbons read
// (the panel is labelled `demo`); otherwise the live shape drives it.
function flowData(session, pricing) {
  const inCost = (session.tokensIn / 1e6) * pricing.inUsdPerMTok;
  const outCost = (session.tokensOut / 1e6) * pricing.outUsdPerMTok;
  let costIn = inCost, costOut = outCost, saved = session.savedUsd, spend = session.costUsd;

  const anyValue = costIn + costOut + saved + spend;
  if (anyValue <= 0) {
    // illustrative demo proportions
    costIn = 1.0; costOut = 4.2; saved = 2.8; spend = costIn + costOut;
  } else {
    // ensure positive ribbons even if pricing skews one side to 0
    costIn = Math.max(costIn, anyValue * 0.04);
    costOut = Math.max(costOut, anyValue * 0.04);
    if (spend <= 0) spend = costIn + costOut;
    saved = Math.max(saved, 0.0001);
  }

  return {
    nodes: [
      { id: "in", label: "Tokens in", tone: "cyan" },
      { id: "out", label: "Tokens out", tone: "cyan" },
      { id: "value", label: "Value", tone: "gold" },
      { id: "spend", label: "Spent", tone: "gold" },
      { id: "saved", label: "MTP yield", tone: "jade" },
    ],
    links: [
      { source: "in", target: "value", value: costIn, tone: "cyan" },
      { source: "out", target: "value", value: costOut, tone: "gold" },
      { source: "value", target: "spend", value: spend, tone: "gold" },
      { source: "value", target: "saved", value: saved, tone: "jade" },
    ],
  };
}

// Synthetic rolling cost-over-time, deterministically seeded from the session
// so it is stable across re-renders. Two stacked series: input + output spend.
// Last point lands proportional to live spend; clearly demo (panel chip).
function synthStream(session, pricing) {
  const N = 24;
  const inCost = (session.tokensIn / 1e6) * pricing.inUsdPerMTok;
  const outCost = (session.tokensOut / 1e6) * pricing.outUsdPerMTok;
  const totalSpend = session.costUsd > 0 ? session.costUsd : (inCost + outCost);
  // per-interval average; if no spend, use a small demo baseline
  const base = totalSpend > 0 ? totalSpend / N : 0.06;
  const outShare = (outCost + inCost) > 0 ? outCost / (outCost + inCost) : STEADY_OUT_FRACTION;

  // deterministic wobble
  let seed = 1337 + Math.round((session.requests + 1) * 7.31);
  const wob = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const inData = [];
  const outData = [];
  for (let i = 0; i < N; i++) {
    // a soft ramp toward the present + wobble, so it reads like accruing spend
    const ramp = 0.55 + 0.9 * (i / (N - 1));
    const total = base * ramp * (0.7 + 0.6 * wob());
    outData.push(total * outShare);
    inData.push(total * (1 - outShare));
  }
  return [
    { label: "Input", tone: "jade", data: inData },
    { label: "Output", tone: "gold", data: outData },
  ];
}

// ── local DOM helper ─────────────────────────────────────────────────────────
function addListener(node, ev, fn, opts) {
  node.addEventListener(ev, fn, opts);
  return () => node.removeEventListener(ev, fn, opts);
}
