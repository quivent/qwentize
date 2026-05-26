// views/metrics.js — "Engine": the precise engine room of qwentize.
//
// Live server vitals from the llama.cpp Prometheus /metrics scrape + /slots.
// This is the instrumentation aesthetic — molten gold readouts over obsidian,
// with cooler cyan structural accents. Every figure is honest: it shows ONLY
// the metrics the server actually exposes, and degrades to a tasteful "not
// exposed" panel on older servers without --metrics/--slots.
//
// Owns ONLY this file + css/metrics.css. Default export shape is frozen
// (DESIGN_SYSTEM.md §5). Vanilla, no deps, offline. DOM built with ctx.el; no
// innerHTML of untrusted text. Uses ctx.viz (gauge/stream/line/sparkline) +
// ctx.fmt. Polls api.metrics()/api.slots() (~2s) and also reads/subscribes to
// store 'metrics'/'slots' (filled by the services agent) as a faster source.
//
// Metric names are grounded in this project's own server scraper (cmd_server.go):
//   llamacpp:predicted_tokens_seconds   gen tok/s (now)
//   llamacpp:prompt_tokens_seconds      prompt eval tok/s (now)
//   llamacpp:kv_cache_usage_ratio       KV-cache used (0..1)
//   llamacpp:kv_cache_tokens            KV-cache tokens
//   llamacpp:requests_processing        requests in flight
//   llamacpp:requests_deferred          requests queued/deferred
//   llamacpp:tokens_predicted_total     cumulative generated tokens (counter)
//   llamacpp:prompt_tokens_total        cumulative prompt tokens (counter)
//   llamacpp:n_decode_total / requests_total — counters, where present
// Names vary by build, so each lookup tries several aliases and shows only what
// is present.

const POLL_MS = 2000;       // direct fallback poll cadence
const WINDOW = 60;          // rolling-window length (points) for the token stream
const SLOT_STATE_BUSY = new Set([1, 2, 3]); // llama.cpp slot.state: 0 = idle

// Defensive metric lookup: returns the first present alias, else NaN.
function pick(m, ...keys) {
  if (!m) return NaN;
  for (const k of keys) {
    const v = m[k];
    if (typeof v === "number" && !Number.isNaN(v)) return v;
  }
  return NaN;
}
const isNum = (n) => typeof n === "number" && !Number.isNaN(n);

export default {
  id: "metrics",
  title: "Engine",
  icon: "gauge",
  nav: true,
  order: 5,

  async mount(root, ctx) {
    const { el, icon, store, api, fmt, viz, motion } = ctx;
    const cleanups = [];
    const motionOn = (() => { try { return motion?.prefersMotion?.() !== false; } catch { return true; } })();

    // ── rolling state ──────────────────────────────────────────────────────
    // We accumulate token totals + derived rates while the view is mounted.
    const roll = {
      predicted: [],   // predicted-token rate (tok/s) per sample
      prompt: [],      // prompt-token rate (tok/s) per sample
      predTotal: [],   // cumulative predicted tokens (for the stream ribbon)
      promptTotal: [], // cumulative prompt tokens
    };
    let last = null;     // last { t, predTotal, promptTotal } for delta-rate derivation
    let nCtx = NaN;      // context window (from /props via slots, or store)

    const pushRoll = (arr, v) => { arr.push(v); if (arr.length > WINDOW) arr.shift(); };

    // ── shell ────────────────────────────────────────────────────────────────
    const view = el("section.v-metrics", { aria: { label: "Engine — live server instrumentation" } });

    // header
    const statusDot = el("span.v-metrics__status-dot");
    const statusText = el("span.v-metrics__status-text", { text: "connecting…" });
    const header = el("header.v-metrics__head",
      el("div.v-metrics__head-main",
        el("div.v-metrics__crest",
          icon("gauge", { size: 18, class: "v-metrics__crest-icon" }),
          el("span.v-metrics__eyebrow", { text: "Engine room" }),
        ),
        el("h1.v-metrics__title", { text: "Live instrumentation" }),
        el("p.v-metrics__sub.text-muted", {
          text: "Real-time vitals from the llama.cpp decoder — throughput, KV-cache pressure, and per-slot occupancy.",
        }),
      ),
      el("div.v-metrics__status", { aria: { live: "polite" } }, statusDot, statusText),
    );

    // ── body containers (toggled between live + empty) ───────────────────────
    const body = el("div.v-metrics__body");
    const empty = el("div.v-metrics__empty", { hidden: "" });

    // ===== EMPTY / 404 STATE =================================================
    empty.appendChild(el("div.v-metrics__empty-card.surface",
      icon("gauge", { size: 30, class: "v-metrics__empty-icon" }),
      el("h2.v-metrics__empty-title", { text: "Instrumentation not exposed" }),
      el("p.v-metrics__empty-text.text-muted", {
        text: "This server isn't publishing /metrics or /slots. Restart it with the observability flags to light up the engine room:",
      }),
      el("code.v-metrics__empty-cmd.mono", { text: "qwentize serve --metrics --slots" }),
      el("p.v-metrics__empty-note.text-faint", {
        text: "Both flags are on by default in recent builds — older or upstream llama-server instances may need them passed explicitly.",
      }),
    ));

    // ===== GAUGES ============================================================
    // Each gauge tracks its own max so the needle stays meaningful as load
    // ramps (auto-ranging — instruments, not fixed dials). Defaults read sane.
    const gaugeDefs = [
      { id: "predRate", label: "Generate", unit: "tok/s", tone: "gold", max: 80, format: (n) => n.toFixed(0) },
      { id: "promptRate", label: "Prompt eval", unit: "tok/s", tone: "gold", max: 400, format: (n) => n.toFixed(0) },
      { id: "kv", label: "KV-cache", unit: "%", tone: "jade", max: 100, format: (n) => n.toFixed(0) },
      { id: "queue", label: "Queue depth", unit: "", tone: "cyan", max: 4, format: (n) => n.toFixed(0) },
      { id: "active", label: "Active slots", unit: "", tone: "cyan", max: 1, format: (n) => n.toFixed(0) },
    ];
    const gauges = {};
    const gaugeGrid = el("div.v-metrics__gauges");
    for (const g of gaugeDefs) {
      const node = viz.gauge({ value: NaN, min: 0, max: g.max, label: g.label, unit: g.unit, tone: g.tone, format: g.format });
      gauges[g.id] = { node, max: g.max, present: false };
      gaugeGrid.appendChild(el("div.v-metrics__gauge.card", { dataset: { metric: g.id } }, node));
    }

    // ===== TOKEN FLOW (rolling stream + line) ================================
    let tokenStream = null;
    const streamHost = el("div.v-metrics__stream");
    const flowLegend = el("div.v-metrics__legend",
      legendItem("cyan", "Prompt tokens"),
      legendItem("gold", "Generated tokens"),
    );
    const flowFigPrompt = el("span.v-metrics__flow-fig.tnum.text-cyan", { text: "—" });
    const flowFigPred = el("span.v-metrics__flow-fig.tnum.text-gold", { text: "—" });
    const flowPanel = el("section.v-metrics__panel.card",
      panelHead("flow", "Token flow", el("span.chip.chip--cyan", { text: "rolling 2m" })),
      el("div.v-metrics__flow-figrow",
        el("div.v-metrics__flow-stat",
          el("span.v-metrics__flow-label", { text: "Prompt total" }),
          flowFigPrompt,
        ),
        el("div.v-metrics__flow-stat",
          el("span.v-metrics__flow-label", { text: "Generated total" }),
          flowFigPred,
        ),
      ),
      streamHost,
      flowLegend,
    );

    // ===== RATE TRENDS (sparkline mini-trends) ===============================
    let predSpark = null, promptSpark = null;
    const predSparkHost = el("div.v-metrics__trend-spark");
    const promptSparkHost = el("div.v-metrics__trend-spark");
    const predSparkFig = el("span.v-metrics__trend-fig.tnum", { text: "—" });
    const promptSparkFig = el("span.v-metrics__trend-fig.tnum", { text: "—" });
    const trendPanel = el("section.v-metrics__panel.card",
      panelHead("spark", "Throughput trend", null),
      el("div.v-metrics__trend",
        el("div.v-metrics__trend-row",
          el("span.v-metrics__trend-label", { text: "Generate" }),
          predSparkFig,
          el("span.v-metrics__trend-unit.text-faint", { text: "tok/s" }),
          predSparkHost,
        ),
        el("div.v-metrics__trend-row",
          el("span.v-metrics__trend-label", { text: "Prompt eval" }),
          promptSparkFig,
          el("span.v-metrics__trend-unit.text-faint", { text: "tok/s" }),
          promptSparkHost,
        ),
      ),
    );

    // ===== REQUEST COUNTERS ==================================================
    const counterDefs = [
      { id: "total", label: "Requests", tone: "ink", icon: "flow" },
      { id: "processing", label: "Processing", tone: "cyan", icon: "bolt" },
      { id: "deferred", label: "Deferred", tone: "gold", icon: "clock" },
      { id: "decoded", label: "Decode steps", tone: "ink", icon: "spark" },
    ];
    const counters = {};
    const counterGrid = el("div.v-metrics__counters");
    for (const c of counterDefs) {
      const fig = el("span.v-metrics__counter-fig.tnum", { text: "—" });
      counters[c.id] = fig;
      counterGrid.appendChild(el("div.v-metrics__counter.surface", { dataset: { counter: c.id } },
        icon(c.icon, { size: 15, class: "v-metrics__counter-icon text-" + c.tone }),
        el("div.v-metrics__counter-body",
          fig,
          el("span.v-metrics__counter-label", { text: c.label }),
        ),
      ));
    }
    const counterPanel = el("section.v-metrics__panel.card",
      panelHead("scales", "Request flow", null),
      counterGrid,
    );

    // ===== PER-SLOT CARDS ====================================================
    const slotGrid = el("div.v-metrics__slots", { aria: { live: "polite", label: "Per-slot status" } });
    const slotCount = el("span.v-metrics__slot-count.chip", { text: "—" });
    const slotPanel = el("section.v-metrics__panel.card",
      panelHead("gpu", "Slots", slotCount),
      slotGrid,
    );

    // ── assemble body ─────────────────────────────────────────────────────
    body.appendChild(el("div.v-metrics__gauges-wrap", gaugeGrid));
    body.appendChild(el("div.v-metrics__columns",
      el("div.v-metrics__col",
        flowPanel,
        trendPanel,
      ),
      el("div.v-metrics__col",
        counterPanel,
        slotPanel,
      ),
    ));

    view.appendChild(header);
    view.appendChild(body);
    view.appendChild(empty);
    root.appendChild(view);

    // reveal cascade for the gauges + panels
    if (motionOn) {
      try {
        const cards = view.querySelectorAll(".v-metrics__gauge, .v-metrics__panel");
        motion?.stagger?.(cards, (n) => motion.enter(n), { delay: 40 });
      } catch { /* noop */ }
    }

    // ── live wiring ──────────────────────────────────────────────────────────
    let haveMetrics = false;   // ever seen a metrics scrape?
    let haveSlots = false;     // ever seen slots?
    let metricsFailed = false; // last metrics scrape 404/errored?

    function setStatus(state, label) {
      statusDot.dataset.state = state;       // 'ok' | 'idle' | 'down'
      statusText.textContent = label;
    }

    function showEmpty(show) {
      body.hidden = show;
      empty.hidden = !show;
    }

    // Apply a parsed Prometheus map to the gauges / counters / stream.
    function applyMetrics(m) {
      if (!m || typeof m !== "object") return;
      haveMetrics = true;
      metricsFailed = false;

      const predRate = pick(m, "llamacpp:predicted_tokens_seconds", "llamacpp:n_predict_seconds");
      const promptRate = pick(m, "llamacpp:prompt_tokens_seconds", "llamacpp:n_prompt_tokens_seconds");
      const kvRatio = pick(m, "llamacpp:kv_cache_usage_ratio", "llamacpp:kv_cache_usage");
      const processing = pick(m, "llamacpp:requests_processing", "llamacpp:n_requests_processing");
      const deferred = pick(m, "llamacpp:requests_deferred", "llamacpp:n_requests_deferred");
      const predTotal = pick(m, "llamacpp:tokens_predicted_total", "llamacpp:n_tokens_predicted_total", "llamacpp:tokens_predicted");
      const promptTotal = pick(m, "llamacpp:prompt_tokens_total", "llamacpp:n_prompt_tokens_total", "llamacpp:prompt_tokens");
      const reqTotal = pick(m, "llamacpp:requests_total", "llamacpp:n_requests_total");
      const decodeTotal = pick(m, "llamacpp:n_decode_total", "llamacpp:decode_total");

      // Derive a fresh per-second rate from counter deltas — more honest than
      // the server's instantaneous "now" field when a request just finished.
      const now = performance.now();
      let derivedPred = NaN, derivedPrompt = NaN;
      if (last && isNum(predTotal) && isNum(last.predTotal)) {
        const dt = (now - last.t) / 1000;
        if (dt > 0.1) {
          const dp = predTotal - last.predTotal;
          if (dp >= 0) derivedPred = dp / dt;
          if (isNum(promptTotal) && isNum(last.promptTotal)) {
            const dq = promptTotal - last.promptTotal;
            if (dq >= 0) derivedPrompt = dq / dt;
          }
        }
      }
      if (isNum(predTotal)) last = { t: now, predTotal, promptTotal: isNum(promptTotal) ? promptTotal : NaN };

      // Prefer the server's instantaneous rate when nonzero; else the derived
      // delta-rate; else 0 (idle, not "no data").
      const genRate = isNum(predRate) && predRate > 0 ? predRate
        : (isNum(derivedPred) ? derivedPred : (isNum(predRate) ? predRate : NaN));
      const evalRate = isNum(promptRate) && promptRate > 0 ? promptRate
        : (isNum(derivedPrompt) ? derivedPrompt : (isNum(promptRate) ? promptRate : NaN));

      // ── gauges ──
      updateGauge("predRate", genRate);
      updateGauge("promptRate", evalRate);
      updateGauge("kv", isNum(kvRatio) ? kvRatio * 100 : NaN);
      updateGauge("queue", deferred);

      // ── rolling trends ──
      if (isNum(genRate)) { pushRoll(roll.predicted, Math.max(0, genRate)); }
      if (isNum(evalRate)) { pushRoll(roll.prompt, Math.max(0, evalRate)); }
      renderSparks();

      // ── token-flow ribbon: track cumulative totals over the window ──
      if (isNum(predTotal)) pushRoll(roll.predTotal, predTotal);
      if (isNum(promptTotal)) pushRoll(roll.promptTotal, promptTotal);
      renderStream();
      flowFigPred.textContent = isNum(predTotal) ? fmt.tokens(predTotal) : "—";
      flowFigPrompt.textContent = isNum(promptTotal) ? fmt.tokens(promptTotal) : "—";

      // ── counters ──
      setCounter("total", reqTotal);
      setCounter("processing", processing);
      setCounter("deferred", deferred);
      setCounter("decoded", decodeTotal);

      // status line
      const busy = (isNum(processing) && processing > 0) || (isNum(genRate) && genRate > 0.5);
      setStatus(busy ? "ok" : "idle", busy ? "decoding" : "idle");

      showEmpty(false);
    }

    function updateGauge(id, value) {
      const g = gauges[id];
      if (!g) return;
      if (!isNum(value)) { try { g.node.update({ value: NaN }); } catch { /* noop */ } return; }
      g.present = true;
      // auto-range: grow the dial headroom but never shrink below the default
      if (value > g.max * 0.92) { g.max = niceMax(value); try { g.node.update({ max: g.max }); } catch { /* noop */ } }
      try { g.node.update({ value }); } catch { /* noop */ }
    }

    function setCounter(id, value) {
      const fig = counters[id];
      if (!fig) return;
      if (!isNum(value)) { fig.textContent = "—"; return; }
      const txt = value >= 10000 ? fmt.numCompact(value) : fmt.num(Math.round(value));
      if (fig.textContent !== txt) {
        fig.textContent = txt;
        if (motionOn) { try { motion.pulse(fig.parentElement, id === "processing" ? "cyan" : "gold"); } catch { /* noop */ } }
      }
    }

    function renderSparks() {
      predSparkFig.textContent = roll.predicted.length ? roll.predicted[roll.predicted.length - 1].toFixed(1) : "—";
      promptSparkFig.textContent = roll.prompt.length ? roll.prompt[roll.prompt.length - 1].toFixed(1) : "—";
      if (roll.predicted.length >= 2) {
        if (!predSpark) {
          predSpark = viz.sparkline(roll.predicted, { tone: "gold", fill: true, height: 30, width: 160, format: (n) => n.toFixed(0) });
          predSparkHost.appendChild(predSpark);
        } else { try { predSpark.update(roll.predicted); } catch { /* noop */ } }
      }
      if (roll.prompt.length >= 2) {
        if (!promptSpark) {
          promptSpark = viz.sparkline(roll.prompt, { tone: "cyan", fill: true, height: 30, width: 160, format: (n) => n.toFixed(0) });
          promptSparkHost.appendChild(promptSpark);
        } else { try { promptSpark.update(roll.prompt); } catch { /* noop */ } }
      }
    }

    // The stream ribbon shows per-sample token *gains* (deltas of the totals),
    // so the ribbon breathes with live activity rather than the ever-rising
    // counter. Prompt (cyan) + generated (gold) stacked.
    function deltas(arr) {
      const out = [];
      for (let i = 1; i < arr.length; i++) out.push(Math.max(0, arr[i] - arr[i - 1]));
      return out;
    }
    function renderStream() {
      const predD = deltas(roll.predTotal);
      const promptD = deltas(roll.promptTotal);
      const n = Math.max(predD.length, promptD.length);
      if (n < 2) return;
      const pad = (a) => { const r = a.slice(); while (r.length < n) r.unshift(0); return r; };
      const series = [
        { label: "Prompt", tone: "cyan", data: pad(promptD) },
        { label: "Generated", tone: "gold", data: pad(predD) },
      ];
      if (!tokenStream) {
        tokenStream = viz.stream(series, { height: 130, width: 360, baseline: "zero" });
        streamHost.appendChild(tokenStream);
      } else {
        try { tokenStream.update(series); } catch { /* noop */ }
      }
    }

    // Apply /slots array to the per-slot card grid.
    function applySlots(slots) {
      if (!Array.isArray(slots)) return;
      haveSlots = true;
      const active = slots.filter(isSlotBusy).length;
      slotCount.textContent = slots.length
        ? `${active} busy · ${slots.length - active} idle`
        : "no slots";
      updateGauge("active", active);
      const ag = gauges.active;
      if (ag && slots.length && ag.max < slots.length) { ag.max = slots.length; try { ag.node.update({ max: slots.length }); } catch { /* noop */ } }

      // pick up n_ctx from the first slot if present (for context-used bars)
      const cand = slots.find((s) => isNum(num(s, "n_ctx")));
      if (cand) nCtx = num(cand, "n_ctx");

      renderSlotCards(slots);
      showEmpty(false);
    }

    function renderSlotCards(slots) {
      clearNode(slotGrid);
      if (!slots.length) {
        slotGrid.appendChild(el("div.v-metrics__slot-empty.text-muted", { text: "Server reports no slots." }));
        return;
      }
      slots.forEach((s, i) => slotGrid.appendChild(slotCard(s, i)));
    }

    function slotCard(s, i) {
      const id = num(s, "id");
      const idx = isNum(id) ? id : i;
      const busy = isSlotBusy(s);
      const used = firstNum(s, "n_ctx_used", "n_past", "cache_tokens", "n_tokens", "n_cache_tokens", "n_prompt_tokens");
      const cap = firstNum(s, "n_ctx") || (isNum(nCtx) ? nCtx : NaN);
      const predicted = firstNum(s, "n_decoded", "n_predicted", "tokens_predicted");
      const frac = isNum(used) && isNum(cap) && cap > 0 ? Math.min(1, used / cap) : NaN;

      const card = el("article.v-metrics__slot.surface", {
        class: busy ? "is-busy" : "is-idle",
        aria: { label: `Slot ${idx}: ${busy ? "processing" : "idle"}${isNum(frac) ? `, context ${(frac * 100).toFixed(0)}% used` : ""}.` },
      });

      card.appendChild(el("div.v-metrics__slot-top",
        el("span.v-metrics__slot-id.mono", { text: "slot " + idx }),
        el("span.v-metrics__slot-state", { class: busy ? "is-busy" : "is-idle" },
          el("span.v-metrics__slot-pip"),
          el("span", { text: busy ? "processing" : "idle" }),
        ),
      ));

      // context-used bar
      const bar = el("div.v-metrics__slot-bar");
      const fill = el("div.v-metrics__slot-bar-fill", { class: busy ? "is-busy" : "" });
      if (isNum(frac)) fill.style.width = (frac * 100).toFixed(1) + "%";
      bar.appendChild(fill);
      card.appendChild(bar);

      card.appendChild(el("div.v-metrics__slot-meta",
        slotStat("ctx", isNum(used) && isNum(cap)
          ? `${fmt.num(Math.round(used))} / ${fmt.num(Math.round(cap))}`
          : (isNum(used) ? fmt.num(Math.round(used)) : "—")),
        slotStat("tok", isNum(predicted) ? fmt.num(Math.round(predicted)) : "—"),
      ));

      return card;
    }

    function slotStat(label, value) {
      return el("div.v-metrics__slot-stat",
        el("span.v-metrics__slot-stat-label", { text: label }),
        el("span.v-metrics__slot-stat-value.tnum", { text: value }),
      );
    }

    // ── data sources: store (fast) + direct poll (fallback) ──────────────────
    // 1) subscribe to store keys the services agent fills.
    cleanups.push(store.subscribe("metrics", (m) => { if (m) applyMetrics(m); }));
    cleanups.push(store.subscribe("slots", (s) => { if (s) applySlots(s); }));

    // 2) direct polling fallback (also primary if services agent is inert).
    let polling = false;
    async function poll() {
      if (polling) return;
      polling = true;
      try {
        const [mRes, sRes] = await Promise.allSettled([api.metrics(), api.slots()]);
        if (mRes.status === "fulfilled") { applyMetrics(mRes.value); }
        else { metricsFailed = true; }
        if (sRes.status === "fulfilled") { applySlots(sRes.value); }
        else if (mRes.status !== "fulfilled") { /* both failed below */ }

        // honest empty state: only when BOTH sources have never produced data.
        if (!haveMetrics && !haveSlots) {
          showEmpty(true);
          setStatus("down", "not exposed");
        }
      } catch {
        if (!haveMetrics && !haveSlots) { showEmpty(true); setStatus("down", "unreachable"); }
      } finally {
        polling = false;
      }
    }

    // seed from whatever the store already holds, then poll immediately.
    const seedM = store.get("metrics");
    const seedS = store.get("slots");
    if (seedM) applyMetrics(seedM);
    if (seedS) applySlots(seedS);
    poll();

    // interval — paused while the tab is hidden to avoid pointless scrapes.
    let timer = null;
    const startTimer = () => { if (timer == null) timer = setInterval(poll, POLL_MS); };
    const stopTimer = () => { if (timer != null) { clearInterval(timer); timer = null; } };
    startTimer();

    const onVisibility = () => {
      if (document.hidden) { stopTimer(); }
      else { poll(); startTimer(); }
    };
    document.addEventListener("visibilitychange", onVisibility);
    cleanups.push(() => document.removeEventListener("visibilitychange", onVisibility));

    // ── cleanup ────────────────────────────────────────────────────────────
    return () => {
      stopTimer();
      for (const fn of cleanups) { try { fn(); } catch { /* noop */ } }
      const all = [tokenStream, predSpark, promptSpark, ...Object.values(gauges).map((g) => g.node)];
      for (const n of all) { try { n && n.destroy && n.destroy(); } catch { /* noop */ } }
    };

    // ── local helpers (defined after return is fine — hoisted) ───────────────
    function panelHead(ic, title, trailing) {
      return el("div.v-metrics__panel-head",
        el("div.v-metrics__panel-titlewrap",
          icon(ic, { size: 15, class: "v-metrics__panel-icon" }),
          el("h2.v-metrics__panel-title", { text: title }),
        ),
        trailing || null,
      );
    }
    function legendItem(tone, label) {
      return el("span.v-metrics__legend-item",
        el("span.v-metrics__legend-swatch", { dataset: { tone } }),
        el("span.v-metrics__legend-label", { text: label }),
      );
    }
  },
};

// ── pure helpers ─────────────────────────────────────────────────────────────
function num(obj, key) {
  const v = obj && obj[key];
  return typeof v === "number" && !Number.isNaN(v) ? v : NaN;
}
function firstNum(obj, ...keys) {
  for (const k of keys) { const v = num(obj, k); if (typeof v === "number" && !Number.isNaN(v)) return v; }
  return NaN;
}
function isSlotBusy(s) {
  if (!s || typeof s !== "object") return false;
  if (typeof s.is_processing === "boolean") return s.is_processing;
  if (typeof s.state === "string") return /process|busy|run|gen/i.test(s.state);
  if (typeof s.state === "number") return SLOT_STATE_BUSY.has(s.state);
  return false;
}
function niceMax(v) {
  if (!(v > 0)) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  const step = n <= 1.2 ? 1.5 : n <= 2.5 ? 3 : n <= 5 ? 6 : 10;
  return Math.ceil(step * pow);
}
function clearNode(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
