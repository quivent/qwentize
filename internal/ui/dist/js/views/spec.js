// views/spec.js — "Quiver": the MTP speculative-decoding showcase.
//
// The signature view. It turns the CLI motif "fire ahead, verify behind"
// (»»———→) into living data-art: draft (speculative) tokens are fired ahead
// rightward; each one either LANDS (accepted, jade glow) or is verified-and-
// dropped (rejected, dims and falls). A continuous, tasteful generative stream.
//
// Real numbers come from ctx.api.metrics() where the llama.cpp Prometheus
// fields exist (predicted_tokens_seconds, tokens_predicted_total, …); when the
// server is older / down we fall back to elegant SEED motion, tagged demo.
//
// Owns ONLY this file and css/spec.css. Vanilla, no deps, offline.
// Export shape is frozen: { id:'spec', title:'Quiver', icon:'arrow', nav:true,
// order:1, async mount(root, ctx){...} }.

// ── SEED / DEMO constants ────────────────────────────────────────────────────
// Believable steady-state values for when there is no live MTP backend. Shaped
// so they can later be swapped for a real api/store feed.
const SEED = {
  // current chain settings (no live MTP knob API exists, so these are display)
  kmax: 2,
  thresh: 0.85,
  // steady-state behaviour
  acceptRate: 0.62, // fraction of fired draft tokens that land
  tokPerSec: 78.4, // served decode tok/s (MTP)
  baselineTokPerSec: 41.0, // projected plain-decode tok/s (no draft head)
};

// tune() heatmap, shaped EXACTLY like `qwentize tune` output: rows = KMAX,
// cols = THRESH. Values are tok/s. Honest about single-head MTP: K=1 can sit
// BELOW the plain baseline (~41), the chain only pays off deeper / well-tuned.
const TUNE_KMAX = [1, 2, 3];
const TUNE_THRESH = [0.8, 0.85, 0.9];
// row-major grid[kmax][thresh]
const TUNE_GRID = [
  [38.2, 40.1, 39.4], // K=1 — near/below plain decode
  [71.6, 78.4, 74.9], // K=2 — the sweet spot
  [66.0, 70.2, 69.1], // K=3 — deeper, diminishing returns
];

// Pricing assumption for the money story (decode-side $/Mtok, illustrative).
const SEED_USD_PER_MTOK_OUT = 0.60;

// Poll cadence for live metrics.
const POLL_MS = 2000;

export default {
  id: "spec",
  title: "Quiver",
  icon: "arrow",
  nav: true,
  order: 1,

  async mount(root, ctx) {
    const { el, viz, fmt, motion } = ctx;
    const cleanups = [];
    const addCleanup = (fn) => { if (typeof fn === "function") cleanups.push(fn); };

    // Live vs seed state. We mutate `live` from polls; the animation & gauges
    // read from it so demo→real is a smooth handoff.
    const live = {
      acceptRate: SEED.acceptRate,
      tokPerSec: SEED.tokPerSec,
      baselineTokPerSec: SEED.baselineTokPerSec,
      accepted: 0, // cumulative accepted (predicted) tokens
      rejected: 0, // cumulative drafts dropped (modelled)
      isLive: false, // flips true once real /metrics arrive
    };

    // ─────────────────────────────────────────────────────────────────────
    // Header
    // ─────────────────────────────────────────────────────────────────────
    const liveChip = el("span.chip.chip--demo.v-spec__livechip", { text: "demo data" });
    const header = el("header.v-spec__header",
      el("div.v-spec__heading",
        el("h1.v-spec__title", { text: "Quiver" }),
        el("p.v-spec__tagline",
          el("span.v-spec__arrow", { aria: { hidden: "true" }, text: "»»———→" }),
          el("span", { text: "fire ahead, verify behind" }),
        ),
      ),
      el("div.v-spec__headmeta", liveChip),
    );

    // ─────────────────────────────────────────────────────────────────────
    // The signature canvas — the Quiver stream
    // ─────────────────────────────────────────────────────────────────────
    const canvas = el("canvas.v-spec__canvas", { aria: { hidden: "true" } });
    const staticDiagram = el("div.v-spec__static", { hidden: true });
    buildStaticDiagram(el, staticDiagram);

    const canvasCard = el("section.card.v-spec__stage",
      el("div.v-spec__stagehead",
        el("h2.v-spec__stagetitle", { text: "Speculative stream" }),
        el("div.v-spec__legend", { aria: { hidden: "true" } },
          el("span.v-spec__legitem.is-draft", el("i.v-spec__dot"), el("span", { text: "draft fired" })),
          el("span.v-spec__legitem.is-accept", el("i.v-spec__dot"), el("span", { text: "accepted" })),
          el("span.v-spec__legitem.is-reject", el("i.v-spec__dot"), el("span", { text: "rejected" })),
        ),
      ),
      el("div.v-spec__canvaswrap", canvas, staticDiagram),
      el("p.v-spec__caption.text-faint", {
        text: "Each arrow is a draft token the NextN head fired ahead. The base " +
          "model verifies behind: matches land (jade); mismatches are dropped.",
      }),
    );

    // ─────────────────────────────────────────────────────────────────────
    // Metrics row — gauges
    // ─────────────────────────────────────────────────────────────────────
    const acceptGauge = viz.gauge({
      value: SEED.acceptRate * 100, min: 0, max: 100,
      label: "draft acceptance", unit: "%", tone: "jade",
      format: (v) => v.toFixed(0),
    });
    const tpsGauge = viz.gauge({
      value: SEED.tokPerSec, min: 0, max: 120,
      label: "decode rate", unit: "tok/s", tone: "cyan",
      format: (v) => v.toFixed(0),
    });
    const yieldGauge = viz.gauge({
      value: SEED.tokPerSec / SEED.baselineTokPerSec, min: 1, max: 3,
      label: "yield multiple", unit: "×", tone: "gold",
      format: (v) => v.toFixed(2),
    });

    const gaugeCard = (g, sub) => el("div.card.v-spec__gauge", g,
      sub ? el("p.v-spec__gaugesub.text-faint", { text: sub }) : null);

    const metricsRow = el("section.v-spec__gauges",
      gaugeCard(acceptGauge, "drafts that survive verification"),
      gaugeCard(tpsGauge, "tokens emitted per second, served"),
      gaugeCard(yieldGauge, "speedup vs projected plain decode — faster decode, lower $/token"),
    );

    // ─────────────────────────────────────────────────────────────────────
    // Accepted vs rejected — live stream
    // ─────────────────────────────────────────────────────────────────────
    const STREAM_N = 48;
    const acceptSeries = seedSeries(STREAM_N, SEED.acceptRate, 9);
    const rejectSeries = seedSeries(STREAM_N, 1 - SEED.acceptRate, 6);
    const streamViz = viz.stream(
      [
        { label: "accepted", tone: "jade", data: acceptSeries },
        { label: "rejected", tone: "loss", data: rejectSeries },
      ],
      { height: 132, baseline: "wiggle" },
    );
    const acceptedCount = el("span.v-spec__bignum.tnum.text-jade", { text: "0" });
    const rejectedCount = el("span.v-spec__bignum.tnum.text-loss", { text: "0" });
    const streamCard = el("section.card.v-spec__stream",
      el("div.v-spec__streamhead",
        el("h2.v-spec__cardtitle", { text: "Accepted vs rejected" }),
        el("div.v-spec__counts",
          el("span.v-spec__count", el("span.v-spec__countlbl.text-faint", { text: "accepted" }), acceptedCount),
          el("span.v-spec__count", el("span.v-spec__countlbl.text-faint", { text: "rejected" }), rejectedCount),
        ),
      ),
      streamViz,
    );

    // ─────────────────────────────────────────────────────────────────────
    // Chain controls (display / explanatory)
    // ─────────────────────────────────────────────────────────────────────
    const chainCard = el("section.card.v-spec__chain",
      el("h2.v-spec__cardtitle", { text: "Chain controls" }),
      el("p.v-spec__cardsub.text-muted", {
        text: "How deep we fire, and how sure we must be to keep a draft. " +
          "Read-only here — tuned with qwentize tune.",
      }),
      el("div.v-spec__knobs",
        knob(el, "KMAX", String(SEED.kmax), "chain depth",
          "How many tokens the head drafts ahead per step. Deeper = more upside if " +
          "they land, more wasted compute if they don't."),
        knob(el, "THRESH", SEED.thresh.toFixed(2), "acceptance threshold",
          "Confidence a draft must clear to be kept. Higher = fewer but surer " +
          "accepts; lower = bolder, riskier chains."),
      ),
      el("p.v-spec__tradeoff.text-faint", {
        text: "Trade-off: raise KMAX to chase throughput, raise THRESH to cut waste. " +
          "The grid below is where they balance.",
      }),
    );

    // ─────────────────────────────────────────────────────────────────────
    // Tune heatmap — KMAX × THRESH grid of tok/s
    // ─────────────────────────────────────────────────────────────────────
    const peak = peakCell(TUNE_GRID);
    const heat = viz.heatmap(TUNE_GRID, {
      yLabels: TUNE_KMAX.map(String),
      xLabels: TUNE_THRESH.map((t) => t.toFixed(2)),
      yTitle: "KMAX",
      xTitle: "THRESH",
      tone: "gold",
      format: (v) => v.toFixed(0),
    });
    const heatCard = el("section.card.v-spec__tune",
      el("div.v-spec__tunehead",
        el("h2.v-spec__cardtitle", { text: "Tune grid" }),
        el("span.chip.chip--demo", { text: "demo data" }),
      ),
      el("p.v-spec__cardsub.text-muted",
        el("span", { text: "tok/s across the sweep — shaped like " }),
        el("code.v-spec__code", { text: "qwentize tune" }),
        el("span", { text: ". " }),
        el("span.text-faint", {
          text: "Single-head MTP at K=1 can sit below plain decode (~" +
            SEED.baselineTokPerSec.toFixed(0) + " tok/s); the chain pays off when tuned.",
        }),
      ),
      heat,
      el("p.v-spec__peak",
        el("span.text-faint", { text: "peak " }),
        el("strong.text-gold.tnum", { text: TUNE_GRID[peak.r][peak.c].toFixed(1) + " tok/s" }),
        el("span.text-faint", {
          text: " @ KMAX=" + TUNE_KMAX[peak.r] + " THRESH=" + TUNE_THRESH[peak.c].toFixed(2),
        }),
      ),
    );

    // ─────────────────────────────────────────────────────────────────────
    // Explainer — MTP/NextN → money
    // ─────────────────────────────────────────────────────────────────────
    const explainer = el("section.card.v-spec__explain",
      el("h2.v-spec__cardtitle", { text: "Why this is yield" }),
      el("div.v-spec__explainbody",
        el("p",
          el("span.text-cyan", { text: "Multi-Token Prediction" }),
          el("span", {
            text: " adds a small NextN head that drafts several tokens in a single " +
              "forward pass. The full model then verifies the draft in parallel — one " +
              "pass confirms many tokens instead of generating them one at a time.",
          }),
        ),
        el("p",
          el("span", { text: "Every accepted draft is a token you " }),
          el("span.text-jade", { text: "didn't pay full compute for" }),
          el("span", {
            text: ". Higher acceptance means more tokens per GPU-second, which means a " +
              "lower cost per token. Faster decode is, literally, a higher yield on the " +
              "same hardware.",
          }),
        ),
      ),
      el("div.v-spec__moneyrow",
        moneyStat(el, "yieldMult", "1.91×", "yield vs plain", "gold"),
        moneyStat(el, "saveCost", "—", "cost / Mtok out", "jade"),
        moneyStat(el, "savePct", "—", "decode cost cut", "jade"),
      ),
    );

    // ─────────────────────────────────────────────────────────────────────
    // Assemble
    // ─────────────────────────────────────────────────────────────────────
    const view = el("section.v-spec",
      header,
      canvasCard,
      metricsRow,
      el("div.v-spec__split",
        streamCard,
        chainCard,
      ),
      el("div.v-spec__split",
        heatCard,
        explainer,
      ),
    );
    root.appendChild(view);

    // gentle staged entrance (gated by reduced-motion inside motion lib)
    motion.stagger(
      [header, canvasCard, metricsRow, streamCard, chainCard, heatCard, explainer],
      (e) => motion.enter(e),
      { delay: 55 },
    );

    // refs we update from the money/yield math
    const moneyRefs = {
      yieldMult: explainer.querySelector('[data-stat="yieldMult"]'),
      saveCost: explainer.querySelector('[data-stat="saveCost"]'),
      savePct: explainer.querySelector('[data-stat="savePct"]'),
    };

    const recomputeMoney = () => {
      const yld = live.tokPerSec / Math.max(1e-6, live.baselineTokPerSec);
      if (moneyRefs.yieldMult) moneyRefs.yieldMult.textContent = yld.toFixed(2) + "×";
      // cost/token scales inversely with decode rate; show effective vs baseline
      const effUsd = SEED_USD_PER_MTOK_OUT / Math.max(1e-6, yld);
      if (moneyRefs.saveCost) moneyRefs.saveCost.textContent = fmt.usd(effUsd) + "/M";
      const cut = 1 - effUsd / SEED_USD_PER_MTOK_OUT;
      if (moneyRefs.savePct) moneyRefs.savePct.textContent = (cut * 100).toFixed(0) + "%";
    };
    recomputeMoney();

    // ─────────────────────────────────────────────────────────────────────
    // Live metrics polling — wire real fields where present
    // ─────────────────────────────────────────────────────────────────────
    let prevPredicted = null;
    let prevAt = null;
    const poll = async () => {
      let m;
      try { m = await ctx.api.metrics(); } catch { return; } // older server / down → keep demo
      if (!m || typeof m !== "object") return;

      const tps = m["llamacpp:predicted_tokens_seconds"];
      const totalPred = m["llamacpp:tokens_predicted_total"];
      let touched = false;

      if (Number.isFinite(tps) && tps > 0) { live.tokPerSec = tps; touched = true; }

      // derive accepted/rejected counts from cumulative predicted tokens +
      // the modelled acceptance rate (the served path doesn't expose a draft
      // accept counter, so we attribute predicted growth across accept/reject).
      if (Number.isFinite(totalPred)) {
        if (prevPredicted != null && totalPred >= prevPredicted) {
          const d = totalPred - prevPredicted;
          live.accepted += Math.round(d * live.acceptRate);
          live.rejected += Math.round(d * (1 - live.acceptRate) * 0.6);
        }
        prevPredicted = totalPred;
        prevAt = Date.now();
        touched = true;
      }

      if (touched && !live.isLive) {
        live.isLive = true;
        liveChip.classList.remove("chip--demo");
        liveChip.classList.add("chip--jade");
        liveChip.textContent = "live";
        // demo chips on the heatmap/stream stay — those panels remain seeded.
      }

      // retarget gauges + money from the freshest live tok/s
      acceptGauge.update({ value: live.acceptRate * 100 });
      tpsGauge.update({ value: live.tokPerSec });
      yieldGauge.update({ value: live.tokPerSec / Math.max(1e-6, live.baselineTokPerSec) });
      recomputeMoney();

      if (live.isLive) {
        acceptedCount.textContent = fmt.num(live.accepted);
        rejectedCount.textContent = fmt.num(live.rejected);
      }
    };
    // fire once now, then on an interval; clean the timer up on unmount.
    poll();
    const timer = setInterval(poll, POLL_MS);
    addCleanup(() => clearInterval(timer));

    // ─────────────────────────────────────────────────────────────────────
    // Demo counters + stream breathing when not yet live
    // ─────────────────────────────────────────────────────────────────────
    let demoAcc = 0, demoRej = 0;
    const demoTimer = setInterval(() => {
      if (live.isLive) return; // real numbers take over
      const burst = 4 + Math.floor(Math.random() * 6);
      demoAcc += Math.round(burst * live.acceptRate);
      demoRej += Math.round(burst * (1 - live.acceptRate));
      acceptedCount.textContent = fmt.num(demoAcc);
      rejectedCount.textContent = fmt.num(demoRej);
      // breathe the streamgraph
      acceptSeries.shift();
      acceptSeries.push(jitter(live.acceptRate, 9));
      rejectSeries.shift();
      rejectSeries.push(jitter(1 - live.acceptRate, 6));
      streamViz.update([
        { label: "accepted", tone: "jade", data: acceptSeries.slice() },
        { label: "rejected", tone: "loss", data: rejectSeries.slice() },
      ]);
    }, POLL_MS);
    addCleanup(() => clearInterval(demoTimer));

    // ─────────────────────────────────────────────────────────────────────
    // THE signature canvas animation
    // ─────────────────────────────────────────────────────────────────────
    const quiver = startQuiver(canvas, staticDiagram, live, motion);
    addCleanup(quiver.destroy);

    // teardown gauges/heatmap/stream tweens
    addCleanup(() => {
      [acceptGauge, tpsGauge, yieldGauge, heat, streamViz].forEach((v) => {
        try { v.destroy && v.destroy(); } catch { /* ignore */ }
      });
    });

    return () => { for (const fn of cleanups) { try { fn(); } catch { /* ignore */ } } };
  },
};

// ── helpers ───────────────────────────────────────────────────────────────

function knob(el, name, value, sub, explain) {
  return el("div.v-spec__knob",
    el("div.v-spec__knobtop",
      el("span.v-spec__knobname", { text: name }),
      el("span.v-spec__knobval.tnum.text-gold", { text: value }),
    ),
    el("span.v-spec__knobsub.text-muted", { text: sub }),
    el("p.v-spec__knobexplain.text-faint", { text: explain }),
  );
}

function moneyStat(el, key, value, label, tone) {
  return el("div.v-spec__money",
    el("span.v-spec__moneyval.tnum", { dataset: { stat: key }, class: "text-" + tone, text: value }),
    el("span.v-spec__moneylbl.text-faint", { text: label }),
  );
}

function peakCell(grid) {
  let best = -Infinity, r = 0, c = 0;
  for (let i = 0; i < grid.length; i++) {
    for (let j = 0; j < grid[i].length; j++) {
      if (grid[i][j] > best) { best = grid[i][j]; r = i; c = j; }
    }
  }
  return { r, c };
}

// small bounded jitter around a center in [0,1], scaled to a count-ish range
function jitter(center, scale) {
  const j = (Math.random() - 0.5) * 0.22;
  return Math.max(0.04, (center + j)) * scale;
}

function seedSeries(n, center, scale) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(jitter(center, scale));
  return out;
}

// Static, elegant fallback diagram of the "fire ahead, verify behind" idea,
// shown instead of the live canvas when prefers-reduced-motion is on.
function buildStaticDiagram(el, host) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 400 150");
  svg.setAttribute("class", "v-spec__staticsvg");
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label",
    "Diagram: the draft head fires tokens ahead; verification keeps the matches and drops the rest.");

  const line = (x1, y1, x2, y2, cls) => {
    const l = document.createElementNS(NS, "line");
    l.setAttribute("x1", x1); l.setAttribute("y1", y1);
    l.setAttribute("x2", x2); l.setAttribute("y2", y2);
    l.setAttribute("class", cls);
    return l;
  };
  const dot = (x, y, r, cls) => {
    const c = document.createElementNS(NS, "circle");
    c.setAttribute("cx", x); c.setAttribute("cy", y); c.setAttribute("r", r);
    c.setAttribute("class", cls);
    return c;
  };
  const txt = (x, y, s, cls) => {
    const t = document.createElementNS(NS, "text");
    t.setAttribute("x", x); t.setAttribute("y", y); t.setAttribute("class", cls);
    t.textContent = s;
    return t;
  };

  // verify boundary (cyan), drafts fired rightward (gold), accepted (jade), dropped (loss)
  svg.appendChild(line(70, 20, 70, 130, "v-spec__staticverify"));
  svg.appendChild(txt(70, 14, "verify", "v-spec__staticlbl is-verify"));

  const rows = [
    { y: 45, accepted: true },
    { y: 75, accepted: true },
    { y: 105, accepted: false },
  ];
  for (const row of rows) {
    svg.appendChild(line(70, row.y, 320, row.y, "v-spec__staticshaft" + (row.accepted ? " is-accept" : " is-reject")));
    // arrow head
    const head = document.createElementNS(NS, "path");
    const hx = row.accepted ? 320 : 300;
    head.setAttribute("d", `M ${hx} ${row.y} l -9 -5 l 0 10 z`);
    head.setAttribute("class", "v-spec__statichead" + (row.accepted ? " is-accept" : " is-reject"));
    svg.appendChild(head);
    if (row.accepted) {
      svg.appendChild(dot(320, row.y, 5, "v-spec__staticland"));
    } else {
      // dropped: faint X
      svg.appendChild(line(296, row.y - 6, 308, row.y + 6, "v-spec__staticdrop"));
      svg.appendChild(line(308, row.y - 6, 296, row.y + 6, "v-spec__staticdrop"));
    }
  }
  svg.appendChild(txt(335, 79, "land", "v-spec__staticlbl is-land"));
  host.appendChild(svg);
}

// ── The Quiver: Canvas2D generative stream ─────────────────────────────────
// Arrows are "fired ahead" from a left muzzle and travel rightward. As each
// crosses the verify line it resolves: ACCEPT → snaps to a lane and glows jade
// at the landing band; REJECT → dims, slows, and falls away (loss). DPR-aware,
// pauses when the tab is hidden, and yields entirely to a static diagram under
// prefers-reduced-motion.
function startQuiver(canvas, staticDiagram, live, motion) {
  const ctx2d = canvas.getContext("2d");
  let raf = 0;
  let running = false;
  let w = 0, h = 0, dpr = 1;
  const arrows = [];
  let lastSpawn = 0;
  let lastFrame = 0;
  let resizeObs = null;

  // palette pulled from tokens (read once; canvas can't use CSS vars directly)
  const css = getComputedStyle(document.documentElement);
  const C = {
    gold: (css.getPropertyValue("--gold") || "#D9B45A").trim(),
    goldBright: (css.getPropertyValue("--gold-bright") || "#F6DF9A").trim(),
    jade: (css.getPropertyValue("--jade") || "#4ADE80").trim(),
    loss: (css.getPropertyValue("--loss") || "#FF5C5C").trim(),
    cyan: (css.getPropertyValue("--cyan") || "#41E0D0").trim(),
    ink: (css.getPropertyValue("--ink-faint") || "#635F58").trim(),
  };

  const resize = () => {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    w = Math.max(1, Math.floor(r.width));
    h = Math.max(1, Math.floor(r.height));
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  const verifyX = () => w * 0.26; // the "verify behind" boundary
  const muzzleX = () => w * 0.06;

  const spawn = () => {
    const lanes = 7;
    const lane = Math.floor(Math.random() * lanes);
    const y = (h / (lanes + 1)) * (lane + 1) + (Math.random() - 0.5) * 8;
    const accepted = Math.random() < live.acceptRate;
    arrows.push({
      x: muzzleX(),
      y,
      vy: 0,
      speed: 90 + Math.random() * 70, // px/s
      len: 26 + Math.random() * 22,
      accepted,
      resolved: false,
      landGlow: 0,
      alpha: 0,
      fade: 1,
      born: performance.now(),
      // accepted arrows aim for a tidy landing band on the right
      landX: w * (0.78 + Math.random() * 0.12),
      hue: Math.random(),
    });
  };

  const step = (now) => {
    if (!running) return;
    const dt = Math.min(0.05, (now - (lastFrame || now)) / 1000);
    lastFrame = now;

    // spawn cadence scales gently with tok/s so a faster decoder looks busier
    const interval = Math.max(70, 360 - live.tokPerSec * 2.2);
    if (now - lastSpawn > interval) { spawn(); lastSpawn = now; }

    ctx2d.clearRect(0, 0, w, h);
    drawBackdrop(now);

    const vx = verifyX();
    for (let i = arrows.length - 1; i >= 0; i--) {
      const a = arrows[i];
      // fade in
      if (a.alpha < 1) a.alpha = Math.min(1, a.alpha + dt * 4);
      // advance
      a.x += a.speed * dt;
      a.y += a.vy * dt;

      // resolve at the verify boundary
      if (!a.resolved && a.x >= vx) {
        a.resolved = true;
        if (!a.accepted) {
          // verified-and-dropped: slow, droop, fall away
          a.vy = 40 + Math.random() * 50;
          a.speed *= 0.45;
        }
      }

      if (a.resolved && a.accepted) {
        // glide toward the landing band; bloom on arrival
        if (a.x >= a.landX) {
          a.landGlow = Math.min(1, a.landGlow + dt * 3.5);
          a.speed *= 0.86;
          if (a.landGlow >= 1) a.fade -= dt * 0.9;
        }
      }
      if (a.resolved && !a.accepted) {
        a.fade -= dt * 0.55;
      }

      drawArrow(a, vx);

      // cull
      if (a.x > w + 60 || a.y > h + 40 || a.fade <= 0) arrows.splice(i, 1);
    }

    drawVerifyLine(vx, now);
    raf = requestAnimationFrame(step);
  };

  const drawBackdrop = (now) => {
    // faint travelling guide rails to suggest "lanes of fire"
    const lanes = 7;
    ctx2d.save();
    ctx2d.globalAlpha = 0.06;
    ctx2d.strokeStyle = C.ink;
    ctx2d.lineWidth = 1;
    for (let l = 1; l <= lanes; l++) {
      const y = (h / (lanes + 1)) * l;
      ctx2d.beginPath();
      ctx2d.moveTo(muzzleX(), y);
      ctx2d.lineTo(w, y);
      ctx2d.stroke();
    }
    ctx2d.restore();
  };

  const drawVerifyLine = (vx, now) => {
    ctx2d.save();
    const pulse = 0.5 + 0.5 * Math.sin(now / 700);
    ctx2d.strokeStyle = C.cyan;
    ctx2d.globalAlpha = 0.35 + pulse * 0.25;
    ctx2d.lineWidth = 1.5;
    ctx2d.setLineDash([4, 6]);
    ctx2d.beginPath();
    ctx2d.moveTo(vx, h * 0.08);
    ctx2d.lineTo(vx, h * 0.92);
    ctx2d.stroke();
    ctx2d.restore();
  };

  const drawArrow = (a, vx) => {
    const x = a.x, y = a.y;
    const tail = x - a.len;
    ctx2d.save();
    ctx2d.globalAlpha = Math.max(0, a.alpha * a.fade);

    // shaft: gold while in flight (draft), tints to jade on accept-glide,
    // dims to loss when dropped.
    let col = C.gold;
    if (a.resolved && a.accepted) col = a.landGlow > 0 ? C.jade : C.goldBright;
    else if (a.resolved && !a.accepted) col = C.loss;

    if (a.resolved && a.accepted && a.landGlow > 0) {
      ctx2d.shadowColor = C.jade;
      ctx2d.shadowBlur = 14 * a.landGlow;
    } else if (!a.resolved) {
      ctx2d.shadowColor = C.gold;
      ctx2d.shadowBlur = 5;
    }

    // tapered shaft via gradient (muzzle faint → tip bright)
    const grad = ctx2d.createLinearGradient(tail, y, x, y);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, col);
    ctx2d.strokeStyle = grad;
    ctx2d.lineWidth = a.resolved && !a.accepted ? 1.4 : 2;
    ctx2d.lineCap = "round";
    ctx2d.beginPath();
    ctx2d.moveTo(tail, y - a.vy * 0.04);
    ctx2d.lineTo(x, y);
    ctx2d.stroke();

    // arrowhead
    ctx2d.fillStyle = col;
    ctx2d.beginPath();
    ctx2d.moveTo(x, y);
    ctx2d.lineTo(x - 7, y - 4);
    ctx2d.lineTo(x - 7, y + 4);
    ctx2d.closePath();
    ctx2d.fill();

    // landing bloom for accepted arrows
    if (a.resolved && a.accepted && a.landGlow > 0) {
      ctx2d.globalAlpha = Math.max(0, a.landGlow * a.fade) * 0.9;
      ctx2d.fillStyle = C.jade;
      ctx2d.beginPath();
      ctx2d.arc(x, y, 3 + a.landGlow * 3, 0, Math.PI * 2);
      ctx2d.fill();
    }
    ctx2d.restore();
  };

  const start = () => {
    if (running) return;
    running = true;
    lastFrame = 0;
    lastSpawn = 0;
    raf = requestAnimationFrame(step);
  };
  const stop = () => {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  // reduced-motion → static diagram, no canvas loop at all.
  const reduceMotion = !motion.prefersMotion();

  const onVisibility = () => {
    if (reduceMotion) return;
    if (document.hidden) stop();
    else start();
  };

  if (reduceMotion) {
    canvas.hidden = true;
    staticDiagram.hidden = false;
  } else {
    canvas.hidden = false;
    staticDiagram.hidden = true;
    // size after layout settles
    requestAnimationFrame(() => { resize(); start(); });
    if (typeof ResizeObserver === "function") {
      resizeObs = new ResizeObserver(() => resize());
      resizeObs.observe(canvas);
    } else {
      window.addEventListener("resize", resize);
    }
    document.addEventListener("visibilitychange", onVisibility);
  }

  return {
    destroy() {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
      if (resizeObs) resizeObs.disconnect();
      else window.removeEventListener("resize", resize);
    },
  };
}
