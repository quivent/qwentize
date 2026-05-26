// views/train.js — "Studio": the head-training cockpit.
//
// The Studio is where you commission a new asset: you configure a `qwentize
// train` run — the two-phase MTP head-training pipeline — and (aspirationally)
// launch it. Training is an INVESTMENT: you spend GPU-hours to buy a faster
// decoder, and the head pays you back in $/token saved over the model's serving
// life. The cockpit makes that legible — a gold loss curve descending toward
// value, instrument gauges for the silicon, and a live composed command you can
// copy and run for real.
//
// Owns ONLY this file + css/train.css. Default export shape is FROZEN
// (DESIGN_SYSTEM.md §5). Vanilla, no deps, offline. DOM built with ctx.el; no
// innerHTML of untrusted text. The telemetry is a DEMO simulation (§10) driven
// by a pausable JS timer; reduced-motion shows a static representative curve and
// final numbers instead of animating. History is kept LOCAL to the module so it
// never clobbers store.runs (the Ledger owns that key).
//
// Grounded in the qwentize world (README + config.go):
//   `qwentize train [--host --phase --base --heads --tokens --go]`
//   hosts: gh200 (80 GB-class CUDA) · mac (M4, MPS, text-only) · h100
//   bases (config Repos): Qwen/Qwen3.5-27B (has the mtp.* head) ·
//          Qwen/Qwen3.6-27B (head-less, vision-language → text-only train).

// ── grounding: hosts, phases, bases ──────────────────────────────────────────
const HOSTS = [
  { id: "gh200", label: "GH200 · 80 GB CUDA", note: "Grace-Hopper, the workhorse", vram: 96, tps: 142 },
  { id: "h100", label: "H100 · 80 GB CUDA", note: "fast, hungry", vram: 80, tps: 168 },
  { id: "mac", label: "M4 · MPS unified", note: "text-only, quiet", vram: 128, tps: 38 },
];
const HOST_BY_ID = Object.fromEntries(HOSTS.map((h) => [h.id, h]));

const PHASES = [
  { id: 1, label: "Phase 1 — build training data", note: "distil teacher logits into a corpus" },
  { id: 2, label: "Phase 2 — train per-position heads", note: "fit the NextN MTP head" },
];

// Bases mirror config.go Repos. 3.5 carries the mtp.* head; 3.6 is head-less and
// vision-language, so it must train a head (text-only).
const BASES = [
  { id: "Qwen/Qwen3.5-27B", label: "Qwen3.5-27B", note: "carries the mtp.* head" },
  { id: "Qwen/Qwen3.6-27B", label: "Qwen3.6-27B", note: "head-less · text-only" },
  { id: "huihui-ai/Huihui-Qwen3.5-27B-abliterated", label: "Huihui-Qwen3.5-27B", note: "abliterated 3.5" },
  { id: "j-a-a-a-y/Qwen3.5-27B-AWQ-4bit-retrained-mtp", label: "Qwen3.5-27B-AWQ-mtp", note: "AWQ 4-bit, retrained" },
];

// Token-budget presets the `--tokens` flag accepts (compact forms).
const TOKEN_PRESETS = ["500M", "1B", "2B", "4B", "8B"];

// ── default config (a believable, runnable starting point) ───────────────────
const DEFAULTS = {
  host: "gh200",
  phase: 2,
  base: "Qwen/Qwen3.5-27B",
  heads: 1,
  tokens: "2B",
  lr: 0.0003,
  batch: 32,
  warmup: 400,
  go: false,
};

// ── local run history (NOT store.runs — Ledger owns that key) ────────────────
// Clearly synthetic seed lineage, shaped so it could swap for a real feed later.
const SEED_HISTORY = [
  { id: "run-0142", base: "Qwen/Qwen3.5-27B", host: "gh200", heads: 1, tokens: "2B", finalLoss: 1.83, tps: 138, tpsBefore: 96, status: "shipped", when: "3d ago" },
  { id: "run-0138", base: "Qwen/Qwen3.6-27B", host: "mac", heads: 1, tokens: "1B", finalLoss: 2.07, tps: 41, tpsBefore: 33, status: "shipped", when: "6d ago" },
  { id: "run-0131", base: "Qwen/Qwen3.5-27B", host: "h100", heads: 2, tokens: "4B", finalLoss: 1.71, tps: 161, tpsBefore: 104, status: "shipped", when: "12d ago" },
  { id: "run-0129", base: "Qwen/Qwen3.6-27B", host: "gh200", heads: 1, tokens: "500M", finalLoss: 3.4, tps: 99, tpsBefore: 101, status: "underwater", when: "15d ago" },
];

// ── pure helpers ─────────────────────────────────────────────────────────────

// The equivalent `qwentize train` invocation — what you'd actually type.
// Grounded in README flags: --host --phase --base --heads --tokens [--go].
function composeCommand(cfg) {
  const parts = ["qwentize train"];
  if (cfg.host) parts.push("--host " + cfg.host);
  if (cfg.phase != null) parts.push("--phase " + cfg.phase);
  if (cfg.base) parts.push("--base " + cfg.base);
  if (cfg.heads != null) parts.push("--heads " + cfg.heads);
  if (cfg.tokens) parts.push("--tokens " + cfg.tokens);
  if (cfg.go) parts.push("--go");
  return parts.join(" ");
}

// "2B" / "500M" → number of tokens (for run sizing / ETA math).
function parseTokens(s) {
  const m = String(s).trim().match(/^([\d.]+)\s*([kKmMbBtT]?)$/);
  if (!m) return 2e9;
  const n = parseFloat(m[1]);
  const mult = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[m[2].toLowerCase()] || 1;
  return n * mult;
}

// A clamped, deterministic-ish loss target so a descending curve always reads
// as "earned value" rather than random walk. More tokens + a head-bearing base
// → lower achievable loss.
function targetLoss(cfg) {
  let t = 1.62;
  t += cfg.base && cfg.base.includes("3.6") ? 0.34 : 0; // head-less is harder
  t += cfg.heads > 1 ? -0.06 * (cfg.heads - 1) : 0;
  const tk = parseTokens(cfg.tokens);
  t += tk < 1e9 ? 0.5 : tk >= 4e9 ? -0.14 : 0;
  return Math.max(1.1, t);
}

// ── the view ─────────────────────────────────────────────────────────────────
export default {
  id: "train",
  title: "Studio",
  icon: "spark",
  nav: true,
  order: 8,
  async mount(root, ctx) {
    const { el, icon, fmt, viz, motion, toast } = ctx;

    // Live config — a single source of truth the command panel re-renders from.
    const cfg = { ...DEFAULTS };

    // ── run-simulation state ─────────────────────────────────────────────────
    const sim = {
      timer: null,
      running: false,
      step: 0,
      totalSteps: 720,
      loss: 4.2,        // start high, descend toward target
      lossSeries: [],
      tps: 0,
      mem: 0,
      util: 0,
      startedAt: 0,
      elapsed: 0,
    };

    const reduced = !motion.prefersMotion();

    // =========================================================================
    // CONFIG PANEL — maps to `qwentize train` flags
    // =========================================================================
    const sel = (id, label, options, value, note, onChange) => {
      const selEl = el("select.v-train__select", {
        id: "tr-" + id,
        aria: { label },
        on: {
          change: (e) => { onChange(e.target.value); },
        },
      }, options.map((o) =>
        el("option", { value: String(o.id), selected: String(o.id) === String(value) ? "" : null },
          o.label)));
      const noteEl = el("p.v-train__field-note.text-faint", { text: note });
      return { row: el("label.v-train__field", { htmlFor: "tr-" + id },
        el("span.v-train__field-label", { text: label }), selEl, noteEl), noteEl, selEl };
    };

    const num = (id, label, value, opts, onChange) => {
      const inp = el("input.v-train__input.tnum", {
        id: "tr-" + id, type: "number", value: String(value),
        min: opts.min != null ? String(opts.min) : null,
        max: opts.max != null ? String(opts.max) : null,
        step: opts.step != null ? String(opts.step) : null,
        aria: { label },
        on: { input: (e) => onChange(e.target.value) },
      });
      return el("label.v-train__field", { htmlFor: "tr-" + id },
        el("span.v-train__field-label", { text: label }),
        inp,
        opts.note ? el("p.v-train__field-note.text-faint", { text: opts.note }) : null);
    };

    const hostField = sel("host", "Host", HOSTS, cfg.host,
      HOST_BY_ID[cfg.host].note, (v) => { cfg.host = v; refresh(); });
    const phaseField = sel("phase", "Phase",
      PHASES.map((p) => ({ id: p.id, label: p.label })), cfg.phase,
      PHASES.find((p) => p.id === cfg.phase).note, (v) => { cfg.phase = Number(v); refresh(); });
    const baseField = sel("base", "Base model", BASES, cfg.base,
      BASES.find((b) => b.id === cfg.base).note, (v) => { cfg.base = v; refresh(); });

    // tokens as a select of presets (the --tokens compact forms)
    const tokensField = sel("tokens", "Token budget",
      TOKEN_PRESETS.map((t) => ({ id: t, label: t + " tokens" })), cfg.tokens,
      "training tokens the head sees", (v) => { cfg.tokens = v; refresh(); });

    const headsField = num("heads", "Heads", cfg.heads,
      { min: 1, max: 4, step: 1, note: "per-position MTP heads" },
      (v) => { cfg.heads = Math.max(1, Math.round(Number(v) || 1)); refresh(); });

    const lrField = num("lr", "Learning rate", cfg.lr,
      { min: 0.00001, max: 0.01, step: 0.00001, note: "AdamW peak LR" },
      (v) => { cfg.lr = Number(v) || DEFAULTS.lr; refresh(); });
    const batchField = num("batch", "Batch size", cfg.batch,
      { min: 1, max: 512, step: 1, note: "sequences per step" },
      (v) => { cfg.batch = Math.max(1, Math.round(Number(v) || 1)); refresh(); });
    const warmupField = num("warmup", "Warmup steps", cfg.warmup,
      { min: 0, max: 5000, step: 50, note: "linear LR warmup" },
      (v) => { cfg.warmup = Math.max(0, Math.round(Number(v) || 0)); refresh(); });

    const configPanel = el("section.v-train__panel.card.v-train__config",
      el("header.v-train__panel-head",
        el("h2.v-train__panel-title", { text: "Commission" }),
        el("span.chip.chip--cyan", { text: "qwentize train" })),
      el("div.v-train__grid",
        hostField.row, phaseField.row, baseField.row, tokensField.row, headsField),
      el("div.v-train__subhead",
        el("span.v-train__subhead-label", { text: "Learning knobs" }),
        el("span.v-train__rule")),
      el("div.v-train__grid",
        lrField, batchField, warmupField));

    // =========================================================================
    // COMPOSED COMMAND PANEL — live, copyable
    // =========================================================================
    const cmdCode = el("code.v-train__cmd-text", { text: composeCommand(cfg) });
    const goToggle = el("button.v-train__go", {
      type: "button", role: "switch", aria: { checked: String(cfg.go), label: "Append --go (execute for real)" },
      on: { click: () => { cfg.go = !cfg.go; refresh(); } },
    }, el("span.v-train__go-dot"), el("span.v-train__go-label", { text: "--go" }));

    const copyBtn = el("button.btn.btn--ghost.v-train__copy", {
      type: "button",
      on: {
        click: async () => {
          const text = composeCommand(cfg);
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              await navigator.clipboard.writeText(text);
            } else {
              const ta = el("textarea", { value: text, style: { position: "fixed", opacity: "0" } });
              document.body.appendChild(ta); ta.select();
              document.execCommand("copy"); ta.remove();
            }
            toast("Command copied", "gold");
          } catch {
            toast("Copy failed — select manually", "loss");
          }
        },
      },
    }, icon("copy", { size: 16 }), "Copy");

    const cmdPanel = el("section.v-train__panel.card.v-train__cmd",
      el("header.v-train__panel-head",
        el("h2.v-train__panel-title", { text: "Composed command" }),
        el("div.v-train__cmd-actions", goToggle, copyBtn)),
      el("div.v-train__cmd-well",
        el("span.v-train__cmd-prompt", { text: "$" }), cmdCode),
      el("p.v-train__cmd-hint.text-faint", {
        text: "Without --go this is a dry plan. The Studio never executes it; copy it to a host shell to commission the run.",
      }));

    // =========================================================================
    // TELEMETRY PANEL — DEMO simulation
    // =========================================================================
    // Initial representative curve so the chart is never blank.
    const seedCurve = buildCurve(cfg, reduced ? 1 : 0.0);

    const lossChart = viz.line([{ label: "loss", tone: "gold", data: seedCurve }], {
      height: 200, width: 460, smooth: true, fill: true,
      format: (n) => n.toFixed(3),
    });

    const memGauge = viz.gauge({
      value: 0, min: 0, max: HOST_BY_ID[cfg.host].vram, label: "GPU memory", unit: "GB", tone: "gold",
      format: (n) => n.toFixed(0),
    });
    const utilGauge = viz.gauge({
      value: 0, min: 0, max: 100, label: "Utilization", unit: "%", tone: "jade",
      format: (n) => n.toFixed(0),
    });

    // big stat readouts
    const statLoss = el("span.v-train__stat-val.tnum", { text: "—" });
    const statTps = el("span.v-train__stat-val.tnum", { text: "—" });
    const statStep = el("span.v-train__stat-val.tnum", { text: "0 / " + sim.totalSteps });
    const statEta = el("span.v-train__stat-val.tnum", { text: "—" });
    const statElapsed = el("span.v-train__stat-val.tnum", { text: "0s" });

    const stat = (label, valEl, tone) =>
      el("div.v-train__stat", { class: tone ? "v-train__stat--" + tone : null },
        el("span.v-train__stat-label", { text: label }), valEl);

    const startBtn = el("button.btn.btn--gold.v-train__start", { type: "button" },
      icon("spark", { size: 16 }), el("span.v-train__start-label", { text: "Start run" }));
    const pauseBtn = el("button.btn.btn--ghost.v-train__pause", { type: "button", disabled: "" },
      el("span", { text: "Pause" }));
    const stopBtn = el("button.btn.btn--ghost.v-train__stop", { type: "button", disabled: "" },
      el("span", { text: "Stop" }));

    const liveDot = el("span.v-train__live-dot");
    const liveLabel = el("span.v-train__live-label", { text: reduced ? "static preview" : "idle" });

    const telemetryPanel = el("section.v-train__panel.card.v-train__telemetry", { aria: { live: "polite" } },
      el("header.v-train__panel-head",
        el("h2.v-train__panel-title", { text: "Live telemetry" }),
        el("div.v-train__live",
          el("span.chip.chip--demo", { text: "demo" }),
          el("span.v-train__live-status", liveDot, liveLabel))),
      el("div.v-train__chart-wrap",
        el("div.v-train__chart-head",
          el("span.v-train__chart-title", { text: "Training loss" }),
          el("span.v-train__chart-sub.text-faint", { text: "value ascends as loss descends" })),
        lossChart),
      el("div.v-train__gauges", memGauge, utilGauge),
      el("div.v-train__stats",
        stat("Loss", statLoss, "gold"),
        stat("tok/s", statTps, "jade"),
        stat("Step", statStep),
        stat("ETA", statEta),
        stat("Elapsed", statElapsed)),
      el("div.v-train__controls", startBtn, pauseBtn, stopBtn));

    // =========================================================================
    // YIELD / INVESTMENT FRAME
    // =========================================================================
    const yieldBefore = el("span.v-train__yield-val.tnum", { text: "—" });
    const yieldAfter = el("span.v-train__yield-val.tnum.text-jade", { text: "—" });
    const yieldDelta = el("span.v-train__yield-delta.tnum", { text: "—" });
    const yieldPanel = el("section.v-train__panel.card.v-train__yield",
      el("header.v-train__panel-head",
        el("h2.v-train__panel-title", { text: "Projected yield" }),
        el("span.chip.chip--demo", { text: "projection" })),
      el("p.v-train__yield-lede.text-muted", {
        text: "A trained head decodes more tokens per GPU-second — the same output costs less to serve. Training is capital; throughput is the return.",
      }),
      el("div.v-train__yield-row",
        el("div.v-train__yield-cell",
          el("span.v-train__yield-cap.text-faint", { text: "decode now" }), yieldBefore,
          el("span.v-train__yield-unit.text-faint", { text: "tok/s" })),
        el("span.v-train__yield-arrow", { text: "»»———→", aria: { hidden: "true" } }),
        el("div.v-train__yield-cell",
          el("span.v-train__yield-cap.text-faint", { text: "after head" }), yieldAfter,
          el("span.v-train__yield-unit.text-faint", { text: "tok/s" }))),
      el("p.v-train__yield-note", el("span.text-faint", { text: "lower $/token by " }), yieldDelta));

    // =========================================================================
    // HISTORY PANEL — local seed list (does NOT touch store.runs)
    // =========================================================================
    const statusTone = (s) => s === "shipped" ? "jade" : s === "underwater" ? "loss" : "cyan";
    const historyRows = SEED_HISTORY.map((r) => {
      const gain = r.tpsBefore > 0 ? (r.tps - r.tpsBefore) / r.tpsBefore : 0;
      return el("li.v-train__hist-row",
        el("div.v-train__hist-main",
          el("span.v-train__hist-id.tnum", { text: r.id }),
          el("span.v-train__hist-base", { text: (BASES.find((b) => b.id === r.base) || {}).label || r.base }),
          el("span.chip", { class: "chip--" + statusTone(r.status), text: r.status })),
        el("div.v-train__hist-meta",
          el("span.v-train__hist-chip.chip", { text: r.host }),
          el("span.v-train__hist-chip.chip", { text: r.heads + (r.heads === 1 ? " head" : " heads") }),
          el("span.v-train__hist-chip.chip", { text: r.tokens })),
        el("div.v-train__hist-figs",
          el("span.v-train__hist-fig",
            el("span.text-faint", { text: "loss " }),
            el("span.tnum", { text: r.finalLoss.toFixed(2) })),
          el("span.v-train__hist-fig",
            el("span.text-faint", { text: "tok/s " }),
            el("span.tnum.text-jade", { text: fmt.num(r.tps) })),
          el("span.v-train__hist-fig",
            el("span", { class: gain > 0 ? "tnum text-jade" : "tnum text-loss", text: fmt.signedPct(gain) }))));
    });

    const historyPanel = el("section.v-train__panel.card.v-train__history",
      el("header.v-train__panel-head",
        el("h2.v-train__panel-title", { text: "Run history" }),
        el("span.chip.chip--demo", { text: "seed" })),
      el("ul.v-train__hist-list", historyRows));

    // =========================================================================
    // ASSEMBLE
    // =========================================================================
    const view = el("section.v-train",
      el("header.v-train__hero",
        el("div.v-train__hero-text",
          el("h1.v-train__hero-title", { text: "Studio" }),
          el("p.v-train__hero-sub.text-muted", {
            text: "Commission a head. Spend GPU-hours, buy a faster decoder, bank the yield.",
          })),
        el("div.v-train__hero-aside",
          el("span.chip.chip--gold", { text: "head-training cockpit" }))),
      el("div.v-train__cols",
        el("div.v-train__col-left", configPanel, cmdPanel, yieldPanel),
        el("div.v-train__col-right", telemetryPanel, historyPanel)));

    root.appendChild(view);

    if (motion.prefersMotion()) {
      motion.stagger(view.querySelectorAll(".v-train__panel"), (e) => motion.enter(e), { delay: 70 });
    }

    // =========================================================================
    // LIVE WIRING
    // =========================================================================
    // refresh re-renders everything derived from cfg (command, gauges domains,
    // field notes, yield projection).
    function refresh() {
      cmdCode.textContent = composeCommand(cfg);
      goToggle.setAttribute("aria-checked", String(cfg.go));
      goToggle.classList.toggle("v-train__go--on", cfg.go);

      hostField.noteEl.textContent = HOST_BY_ID[cfg.host].note;
      phaseField.noteEl.textContent = (PHASES.find((p) => p.id === cfg.phase) || {}).note || "";
      baseField.noteEl.textContent = (BASES.find((b) => b.id === cfg.base) || {}).note || "";

      const host = HOST_BY_ID[cfg.host];
      // retarget memory gauge domain to the chosen host's VRAM
      if (!sim.running) memGauge.update({ max: host.vram });

      // yield projection: base decode rate → projected with head
      const before = host.tps;
      const after = Math.round(before * (cfg.base.includes("3.6") ? 1.32 : 1.46) * (1 + 0.04 * (cfg.heads - 1)));
      motion.countUp(yieldBefore, before, (n) => fmt.num(Math.round(n)));
      motion.countUp(yieldAfter, after, (n) => fmt.num(Math.round(n)));
      const costDrop = before > 0 ? (after - before) / after : 0;
      yieldDelta.textContent = fmt.pct(costDrop);
      yieldDelta.className = "v-train__yield-delta tnum text-jade";
    }

    // build a representative descending loss curve, `progress` in [0,1] of how
    // much of the run to draw (1 = full static curve for reduced-motion).
    function buildCurve(c, progress) {
      const target = targetLoss(c);
      const start = 4.2;
      const pts = [];
      const n = 64;
      const upto = Math.max(1, Math.round(n * progress));
      for (let i = 0; i < upto; i++) {
        const t = i / (n - 1);
        // exponential-ish descent toward target + deterministic noise
        const base = target + (start - target) * Math.exp(-3.2 * t);
        const noise = Math.sin(i * 1.7) * 0.06 * (1 - t) + Math.sin(i * 0.6) * 0.03;
        pts.push(Math.max(target * 0.97, base + noise));
      }
      return pts;
    }

    // ── the simulation tick ──────────────────────────────────────────────────
    const target = () => targetLoss(cfg);

    function setLive(state) {
      liveDot.className = "v-train__live-dot v-train__live-dot--" + state;
      liveLabel.textContent =
        state === "running" ? "training" :
        state === "paused" ? "paused" :
        state === "done" ? "converged" : "idle";
    }

    function tick() {
      sim.step += 1;
      const prog = sim.step / sim.totalSteps;
      const tgt = target();
      // descend toward target with shrinking noise — gold ascends as loss falls
      const ideal = tgt + (4.2 - tgt) * Math.exp(-3.4 * prog);
      const noise = (Math.random() - 0.5) * 0.12 * (1 - prog) + (Math.random() - 0.5) * 0.04;
      sim.loss = Math.max(tgt * 0.98, ideal + noise);
      sim.lossSeries.push(sim.loss);
      if (sim.lossSeries.length > 64) sim.lossSeries.shift();

      const host = HOST_BY_ID[cfg.host];
      // tok/s climbs as the head warms up; mem/util settle into a working band
      sim.tps = host.tps * (0.5 + 0.5 * Math.min(1, prog * 1.4)) + (Math.random() - 0.5) * 4;
      sim.mem = host.vram * (0.62 + 0.2 * Math.min(1, prog)) + (Math.random() - 0.5) * 1.5;
      sim.util = 78 + Math.sin(sim.step * 0.4) * 8 + (Math.random() - 0.5) * 6;
      sim.util = Math.max(0, Math.min(100, sim.util));
      sim.elapsed = performance.now() - sim.startedAt;

      // render
      lossChart.update([{ label: "loss", tone: "gold", data: sim.lossSeries.slice() }]);
      memGauge.update({ value: sim.mem, max: host.vram });
      utilGauge.update({ value: sim.util });
      statLoss.textContent = sim.loss.toFixed(3);
      statTps.textContent = fmt.num(Math.round(sim.tps));
      statStep.textContent = sim.step + " / " + sim.totalSteps;
      statElapsed.textContent = fmt.duration(sim.elapsed);
      const perStep = sim.elapsed / sim.step;
      statEta.textContent = fmt.duration(perStep * (sim.totalSteps - sim.step));

      if (sim.step >= sim.totalSteps) finishRun();
    }

    function startRun() {
      if (sim.running) return;
      // (re)start fresh if not resuming a paused mid-run
      if (sim.step === 0 || sim.step >= sim.totalSteps) {
        sim.step = 0;
        sim.lossSeries = [];
        sim.startedAt = performance.now();
      } else {
        // resume: shift start so elapsed stays continuous
        sim.startedAt = performance.now() - sim.elapsed;
      }
      sim.running = true;
      startBtn.disabled = true;
      pauseBtn.disabled = false;
      stopBtn.disabled = false;
      startBtn.querySelector(".v-train__start-label").textContent = "Running";
      setLive("running");

      if (reduced) {
        // Reduced-motion: no animated timer. Jump straight to a representative
        // converged state with a static full curve + final numbers.
        const full = buildCurve(cfg, 1);
        sim.lossSeries = full;
        sim.step = sim.totalSteps;
        sim.loss = full[full.length - 1];
        const host = HOST_BY_ID[cfg.host];
        sim.tps = host.tps;
        sim.mem = host.vram * 0.82;
        sim.util = 88;
        lossChart.update([{ label: "loss", tone: "gold", data: full }]);
        memGauge.update({ value: sim.mem, max: host.vram });
        utilGauge.update({ value: sim.util });
        statLoss.textContent = sim.loss.toFixed(3);
        statTps.textContent = fmt.num(Math.round(sim.tps));
        statStep.textContent = sim.totalSteps + " / " + sim.totalSteps;
        statEta.textContent = "0s";
        statElapsed.textContent = "—";
        finishRun();
        return;
      }

      sim.timer = setInterval(tick, 90);
      toast("Run started — telemetry is a demo", "gold");
    }

    function pauseRun() {
      if (!sim.running) return;
      clearTimer();
      sim.running = false;
      startBtn.disabled = false;
      pauseBtn.disabled = true;
      startBtn.querySelector(".v-train__start-label").textContent = "Resume";
      setLive("paused");
    }

    function stopRun() {
      clearTimer();
      sim.running = false;
      sim.step = 0;
      sim.lossSeries = [];
      sim.loss = 4.2;
      startBtn.disabled = false;
      pauseBtn.disabled = true;
      stopBtn.disabled = true;
      startBtn.querySelector(".v-train__start-label").textContent = "Start run";
      setLive("idle");
      lossChart.update([{ label: "loss", tone: "gold", data: buildCurve(cfg, reduced ? 1 : 0.06) }]);
      memGauge.update({ value: 0, max: HOST_BY_ID[cfg.host].vram });
      utilGauge.update({ value: 0 });
      statLoss.textContent = "—";
      statTps.textContent = "—";
      statStep.textContent = "0 / " + sim.totalSteps;
      statEta.textContent = "—";
      statElapsed.textContent = "0s";
    }

    function finishRun() {
      clearTimer();
      sim.running = false;
      startBtn.disabled = false;
      pauseBtn.disabled = true;
      stopBtn.disabled = false;
      startBtn.querySelector(".v-train__start-label").textContent = "Start run";
      setLive("done");
      if (motion.prefersMotion()) {
        motion.pulse(telemetryPanel, "jade");
        motion.shimmer(statTps);
      }
      toast("Converged — head ready to ship", "jade");
    }

    function clearTimer() {
      if (sim.timer) { clearInterval(sim.timer); sim.timer = null; }
    }

    startBtn.addEventListener("click", startRun);
    pauseBtn.addEventListener("click", pauseRun);
    stopBtn.addEventListener("click", stopRun);

    // initial derived render
    refresh();
    if (reduced) {
      // show final-ish numbers at rest so the panel is beautiful with motion off
      statLoss.textContent = seedCurve.length ? seedCurve[seedCurve.length - 1].toFixed(3) : "—";
    }

    // ── cleanup ───────────────────────────────────────────────────────────────
    return () => {
      clearTimer();
      try { lossChart.destroy && lossChart.destroy(); } catch {}
      try { memGauge.destroy && memGauge.destroy(); } catch {}
      try { utilGauge.destroy && utilGauge.destroy(); } catch {}
    };
  },
};
