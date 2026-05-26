// views/ledger.js — "Ledger": training runs as investments.
//
// The Ledger is a private wealth statement. Each MTP head-training run is an
// INVESTMENT: you spend GPU-hours (capital) to buy a faster decoder, and the
// tok/s gain pays you back in $/token saved over the model's serving life. The
// view reports cost, projected return, payback period and ROI like a fund's
// holdings — hairline rules, tabular figures, generous space, nothing gaudy.
//
// Owns ONLY this file + css/ledger.css. Default export shape is FROZEN
// (DESIGN_SYSTEM.md §5). Vanilla, no deps, offline. DOM built with ctx.el; no
// innerHTML of untrusted text. Returns / payback / ROI are PROJECTIONS — every
// such figure is labelled `demo` (§10 demo-data rule). Runs persist to
// store.runs so a modelled investment survives reloads.
//
// Seed lineage is grounded in the qwentize world (README + config.go):
//   `qwentize train [--host --phase --base --heads --tokens --go]`
//   hosts: gh200 (80 GB-class CUDA) · mac (M4, MPS, text-only) · h100
//   bases: Qwen3.5-27B (has the mtp.* head) · Qwen3.6-27B (head-less → must
//          train one, text-only on the M4 via MPS).

// ── investment model (clearly synthetic, deterministic, believable) ──────────
//
// The return on a head-training run is the money its tok/s gain saves you over
// the model's serving life. A faster decoder finishes the same generated tokens
// in fewer GPU-seconds, so:
//
//   gpuCostPerTok(tps)      = gpuUsdPerHr / (tps * 3600)        [$/generated tok]
//   savingPerTok           = gpuCostPerTok(before) - gpuCostPerTok(after)
//   monthlySaving          = savingPerTok * monthlyTokens
//   cost                   = gpuHours * gpuUsdPerHr             [capital invested]
//   paybackMonths          = cost / monthlySaving
//   return (1yr)           = monthlySaving * 12                 [projected]
//   roi                    = (return - cost) / cost
//
// A run that ran but produced no usable speedup (head didn't survive / negative
// acceptance) is underwater: its cost is real, its return ~zero. We keep one for
// honesty. Constants only make the figures *read* like a wealth statement.

const SECONDS_PER_HR = 3600;

// $/generated-token at a given decode rate and GPU price.
function gpuCostPerTok(tps, gpuUsdPerHr) {
  if (!tps || tps <= 0) return 0;
  return gpuUsdPerHr / (tps * SECONDS_PER_HR);
}

// Project the economics of a run from its raw facts + the current GPU price.
// monthlyTokens defaults to a believable served volume for a personal rig.
function project(run, gpuUsdPerHr) {
  const cost = run.gpuHours * gpuUsdPerHr;
  const before = gpuCostPerTok(run.tpsBefore, gpuUsdPerHr);
  const after = gpuCostPerTok(run.tpsAfter, gpuUsdPerHr);
  // saving per generated token (>0 when the run made decode cheaper)
  const savingPerTok = Math.max(0, before - after) * (run.acceptance ?? 1);
  const monthly = savingPerTok * (run.monthlyTokens ?? 0);
  const annualReturn = monthly * 12;
  const paybackMonths = monthly > 0 ? cost / monthly : Infinity;
  const roi = cost > 0 ? (annualReturn - cost) / cost : 0;
  return { cost, savingPerTok, monthly, annualReturn, paybackMonths, roi, before, after };
}

// The equivalent `qwentize train` invocation for a run — what you'd type to
// reproduce it. Grounded in README flags: --host --phase --base --heads --tokens.
function trainCommand(run) {
  const parts = ["qwentize train"];
  if (run.host) parts.push("--host " + run.host);
  if (run.phase != null) parts.push("--phase " + run.phase);
  if (run.base) parts.push("--base " + run.base);
  if (run.heads != null) parts.push("--heads " + run.heads);
  if (run.tokens) parts.push("--tokens " + tokensFlag(run.tokensTrained));
  parts.push("--go");
  return parts.join(" ");
}

// tokens trained → the compact flag form `qwentize train --tokens` expects (2B).
function tokensFlag(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(n % 1e9 ? 1 : 0).replace(/\.0$/, "") + "B";
  if (n >= 1e6) return (n / 1e6).toFixed(n % 1e6 ? 1 : 0).replace(/\.0$/, "") + "M";
  return String(n);
}

// A small deterministic ROI trend for the portfolio header sparkline (12 points,
// "months"), seeded so it's stable across reloads but reads like a climbing book.
function roiTrend(netRoi) {
  let seed = 1337;
  const wob = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff) - 0.5; };
  const pts = [];
  // ramp from break-even-ish up to the current net ROI, with gentle noise
  const start = Math.min(0, netRoi * 0.15);
  for (let i = 0; i < 12; i++) {
    const t = i / 11;
    pts.push(start + (netRoi - start) * t + wob() * Math.abs(netRoi) * 0.06);
  }
  pts[pts.length - 1] = netRoi;
  return pts;
}

// ── SEED — the book. Clearly synthetic; shaped to swap for a real feed later.
// Each run: id, date, name, host, base, heads, tokensTrained, gpuHours,
// tpsBefore/tpsAfter (decode rate before/after the head trained), acceptance
// (draft accept rate), monthlyTokens (served volume the return is projected on),
// status, note, projected (true once it's only a model, not a realized run).
const SEED = [
  {
    id: "run-3527-gh200-h1",
    date: "2026-03-04",
    name: "Qwen3.5-27B MTP head · 1 head",
    host: "gh200",
    base: "Qwen3.5-27B",
    phase: 2,
    heads: 1,
    tokensTrained: 2e9,
    gpuHours: 14,
    tpsBefore: 18.4,   // plain decode, no draft
    tpsAfter: 64.2,    // speculative with the surviving head (Q4_K_M)
    acceptance: 0.71,
    monthlyTokens: 480e6,
    status: "done",
    projected: false,
    note: "The flagship. Trained on the GH200 where the frozen 27B fits; the mtp.* head survived convert (block 64 intact) and speculative-decodes hot at Q4_K_M.",
  },
  {
    id: "run-3527-gh200-h2",
    date: "2026-03-19",
    name: "Qwen3.5-27B MTP head · 2 heads",
    host: "gh200",
    base: "Qwen3.5-27B",
    phase: 2,
    heads: 2,
    tokensTrained: 3.2e9,
    gpuHours: 26,
    tpsBefore: 18.4,
    tpsAfter: 71.5,    // AWQ-4bit retrained, deeper draft chain
    acceptance: 0.74,
    monthlyTokens: 480e6,
    status: "done",
    projected: false,
    note: "A second NextN head deepens the draft chain — more accepted tokens per verify, the leanest yield-bearing instrument in the book. Heavier capital (26 GPU-hrs) but the highest realized yield.",
  },
  {
    id: "run-36-mac-h1",
    date: "2026-04-22",
    name: "Qwen3.6-27B MTP head · text-only (M4)",
    host: "mac",
    base: "Qwen3.6-27B",
    phase: 2,
    heads: 1,
    tokensTrained: 1.4e9,
    gpuHours: 38,        // M4 MPS is slower per token than the GH200
    tpsBefore: 16.0,
    tpsAfter: 47.5,
    acceptance: 0.63,
    monthlyTokens: 220e6,
    status: "done",
    projected: false,
    note: "3.6 ships no mtp.* tensors, so the pipeline trains one — text-only, on the M4's unified memory via MPS. Cheap electricity, long hours; pays back slower but it's the only way to give 3.6 a draft head.",
  },
  {
    id: "run-3527-h100-warm",
    date: "2026-05-10",
    name: "Qwen3.5-27B MTP head · warm-restart",
    host: "h100",
    base: "Qwen3.5-27B",
    phase: 2,
    heads: 1,
    tokensTrained: 900e6,
    gpuHours: 7,
    tpsBefore: 18.4,
    tpsAfter: 66.8,
    acceptance: 0.72,
    monthlyTokens: 480e6,
    status: "done",
    projected: false,
    note: "Warm-restarted from the GH200 checkpoint on a spot H100 — short, cheap, squeezed a touch more acceptance. Best yield-per-GPU-hour in the book.",
  },
  {
    id: "run-huihui-fail",
    date: "2026-04-02",
    name: "Huihui-3.5 abliterated · head (aborted)",
    host: "gh200",
    base: "Qwen3.5-27B",
    phase: 2,
    heads: 1,
    tokensTrained: 1.1e9,
    gpuHours: 12,
    tpsBefore: 41.0,
    tpsAfter: 41.0,      // no speedup — head stripped on convert, draft graph aborts
    acceptance: 0.0,
    monthlyTokens: 120e6,
    status: "done",
    projected: false,
    note: "Underwater. Trained a head on the abliterated lineage, but the convert silently stripped mtp.* — the draft graph aborts at load, so the run bought zero speedup. Capital spent, no return. Kept on the books for honesty.",
  },
  {
    id: "run-36-gh200-queued",
    date: "2026-05-26",
    name: "Qwen3.6-27B MTP head · 2 heads (queued)",
    host: "gh200",
    base: "Qwen3.6-27B",
    phase: 1,
    heads: 2,
    tokensTrained: 3.5e9,
    gpuHours: 30,
    tpsBefore: 16.0,
    tpsAfter: 58.0,      // projected
    acceptance: 0.66,
    monthlyTokens: 300e6,
    status: "queued",
    projected: true,
    note: "Queued: give 3.6 a deeper draft chain on the GH200 once the M4's phase-1 hidden states transfer over. Figures are projected from the 3.5 two-head run.",
  },
];

// status → chip tone + label
const STATUS = {
  done:    { tone: "jade", label: "Settled" },
  running: { tone: "cyan", label: "Running" },
  queued:  { tone: "gold", label: "Queued" },
};

const HOST_LABEL = { gh200: "GH200", mac: "M4 · MPS", h100: "H100" };

export default {
  id: "ledger",
  title: "Ledger",
  icon: "ledger",
  nav: true,
  order: 4,

  async mount(root, ctx) {
    const { el, icon, store, toast, fmt, motion, viz } = ctx;
    const cleanups = [];
    const motionOn = (() => { try { return motion?.prefersMotion?.() !== false; } catch { return true; } })();

    // pricing (the only live input — GPU $/hr drives every figure)
    const pricing = store.get("pricing") || {};
    let gpuUsdPerHr = Number(pricing.gpuUsdPerHr) > 0 ? Number(pricing.gpuUsdPerHr) : 2.5;

    // runs: persisted modelled rows first, else the seed book.
    let runs = Array.isArray(store.get("runs")) && store.get("runs").length
      ? store.get("runs")
      : SEED.slice();
    // make sure the seed is on the books so other views can read it
    if (!Array.isArray(store.get("runs")) || !store.get("runs").length) {
      try { store.set("runs", runs); } catch {}
    }

    let expandedId = null; // which row's detail is open

    // ── shell ────────────────────────────────────────────────────────────────
    const view = el("section.v-ledger", { aria: { label: "Training-run ledger" } });

    // ===== PORTFOLIO SUMMARY BAND ===========================================
    const summaryFigures = {}; // refs for countUp
    const summaryBand = el("header.v-ledger__summary.card");
    const trendMount = el("div.v-ledger__trend");
    const bestMount = el("div.v-ledger__best");

    // ===== LEDGER TABLE ======================================================
    const tableWrap = el("div.v-ledger__tablewrap");

    // ===== MODELLER (new investment) =========================================
    const modeller = el("form.v-ledger__modeller.card", { autocomplete: "off" });

    // ── derived totals ───────────────────────────────────────────────────────
    function computeBook() {
      const rows = runs.map((r) => ({ run: r, p: project(r, gpuUsdPerHr) }));
      const invested = rows.reduce((s, x) => s + x.p.cost, 0);
      const annual = rows.reduce((s, x) => s + x.p.annualReturn, 0);
      const netRoi = invested > 0 ? (annual - invested) / invested : 0;
      // best-yielding = highest ROI among settled (realized) runs
      const settled = rows.filter((x) => x.run.status === "done");
      const best = (settled.length ? settled : rows)
        .slice().sort((a, b) => b.p.roi - a.p.roi)[0] || null;
      return { rows, invested, annual, netRoi, best };
    }

    // ── render the summary band ────────────────────────────────────────────
    function renderSummary() {
      clearNode(summaryBand);
      clearNode(trendMount);
      clearNode(bestMount);
      const book = computeBook();

      const roiTone = book.netRoi >= 0 ? "jade" : "loss";

      // headline figures (count up)
      const investedFig = el("span.v-ledger__stat-figure.tnum", { text: fmt.usd(0), dataset: { value: "0" } });
      const returnFig = el("span.v-ledger__stat-figure.tnum", { text: fmt.usd(0), dataset: { value: "0" } });
      const roiFig = el("span.v-ledger__stat-figure.tnum", { class: "text-" + roiTone, text: "0%", dataset: { value: "0" } });
      summaryFigures.invested = investedFig;
      summaryFigures.return = returnFig;
      summaryFigures.roi = roiFig;

      const stat = (label, figure, sub, demo) => el("div.v-ledger__stat",
        el("div.v-ledger__stat-head",
          el("span.v-ledger__stat-label", { text: label }),
          demo ? el("span.chip.chip--demo", { text: "demo" }) : null,
        ),
        figure,
        sub ? el("span.v-ledger__stat-sub.text-muted", { text: sub }) : null,
      );

      // ROI trend sparkline
      const trend = viz.sparkline(roiTrend(book.netRoi), {
        tone: roiTone,
        height: 40, width: 180, fill: true,
        format: (n) => fmt.signedPct(n, 0),
      });
      trendMount.appendChild(el("div.v-ledger__trend-head",
        el("span.v-ledger__stat-label", { text: "Net ROI trend" }),
        el("span.chip.chip--demo", { text: "demo" }),
      ));
      trendMount.appendChild(trend);

      // best-yielding run
      if (book.best) {
        const b = book.best;
        bestMount.appendChild(el("div.v-ledger__best-head",
          icon("crown", { size: 14, class: "v-ledger__best-icon" }),
          el("span.v-ledger__stat-label", { text: "Best-yielding run" }),
        ));
        bestMount.appendChild(el("div.v-ledger__best-name", { text: b.run.name }));
        bestMount.appendChild(el("div.v-ledger__best-roi.tnum",
          { class: "text-" + (b.p.roi >= 0 ? "jade" : "loss") },
          { text: fmt.signedPct(b.p.roi, 0) + " ROI" }));
      }

      summaryBand.appendChild(el("div.v-ledger__summary-crest",
        icon("ledger", { size: 18, class: "v-ledger__crest-icon" }),
        el("span.v-ledger__eyebrow", { text: "Training capital · MTP head investments" }),
      ));
      summaryBand.appendChild(el("div.v-ledger__summary-grid",
        stat("Total invested", investedFig, "Σ GPU-hours × $" + gpuUsdPerHr.toFixed(2) + "/hr"),
        stat("Projected return", returnFig, "1-yr $/token savings", true),
        stat("Net ROI", roiFig, book.netRoi >= 0 ? "in the green" : "underwater", true),
        el("div.v-ledger__summary-trend", trendMount),
        bestMount,
      ));

      // animate the headline figures
      const settle = () => {
        try { motion?.countUp?.(investedFig, book.invested, (n) => fmt.usd(Math.round(n))); } catch { investedFig.textContent = fmt.usd(book.invested); }
        try { motion?.countUp?.(returnFig, book.annual, (n) => fmt.usd(Math.round(n))); } catch { returnFig.textContent = fmt.usd(book.annual); }
        try { motion?.countUp?.(roiFig, book.netRoi * 100, (n) => (book.netRoi >= 0 ? "+" : "") + n.toFixed(0) + "%"); } catch { roiFig.textContent = fmt.signedPct(book.netRoi, 0); }
        if (!motionOn) {
          investedFig.textContent = fmt.usd(book.invested);
          returnFig.textContent = fmt.usd(book.annual);
          roiFig.textContent = fmt.signedPct(book.netRoi, 0);
        }
      };
      settle();
    }

    // ── render the ledger table ──────────────────────────────────────────────
    function renderTable() {
      clearNode(tableWrap);
      const book = computeBook();

      const head = el("div.v-ledger__caption",
        el("h2.v-ledger__caption-title", { text: "Holdings" }),
        el("span.v-ledger__caption-sub.text-muted", { text: runs.length + " runs · returns & payback are projections" }),
        el("span.chip.chip--demo", { text: "demo" }),
      );

      const table = el("table.v-ledger__table", { role: "table" });
      const cols = [
        ["Date", "left"], ["Run", "left"], ["Host", "left"], ["Base", "left"],
        ["Heads", "right"], ["Tokens", "right"], ["GPU-hrs", "right"],
        ["Cost", "right"], ["Return / yr", "right"], ["Payback", "right"],
        ["ROI", "right"], ["Status", "left"],
      ];
      const thead = el("thead",
        el("tr", ...cols.map(([t, align]) =>
          el("th", { scope: "col", class: "v-ledger__th v-ledger__th--" + align, text: t }))));
      const tbody = el("tbody");

      for (const { run, p } of book.rows) {
        tbody.appendChild(rowFor(run, p));
        if (expandedId === run.id) tbody.appendChild(detailFor(run, p));
      }

      table.appendChild(thead);
      table.appendChild(tbody);
      tableWrap.appendChild(head);
      tableWrap.appendChild(el("div.v-ledger__scroll", table));
    }

    function rowFor(run, p) {
      const roiTone = p.roi >= 0 ? "jade" : "loss";
      const st = STATUS[run.status] || STATUS.queued;
      const isOpen = expandedId === run.id;

      const tr = el("tr.v-ledger__row", {
        class: (run.projected ? "is-projected " : "") + (isOpen ? "is-open" : ""),
        tabindex: "0",
        aria: { expanded: String(isOpen), label: `${run.name}. ${fmt.signedPct(p.roi, 0)} projected ROI. Activate to ${isOpen ? "collapse" : "expand"} details.` },
      });

      const td = (cls, ...kids) => el("td.v-ledger__td" + (cls ? "." + cls : ""), ...kids);

      const cells = [
        td("v-ledger__td--left mono v-ledger__date", { text: run.date }),
        td("v-ledger__td--left v-ledger__namecell",
          el("span.v-ledger__caret", { class: isOpen ? "is-open" : null }, icon("chevron-right", { size: 14 })),
          el("span.v-ledger__name", { text: run.name }),
        ),
        td("v-ledger__td--left",
          el("span.chip.v-ledger__host", { text: HOST_LABEL[run.host] || run.host })),
        td("v-ledger__td--left mono v-ledger__base", { text: run.base }),
        td("v-ledger__td--right tnum", { text: String(run.heads) }),
        td("v-ledger__td--right tnum", { text: tokensFlag(run.tokensTrained) }),
        td("v-ledger__td--right tnum", { text: fmt.num(run.gpuHours) }),
        td("v-ledger__td--right tnum v-ledger__cost", { text: fmt.usd(p.cost) }),
        td("v-ledger__td--right tnum", { class: "text-" + fmt.tone(p.annualReturn), text: p.annualReturn > 0 ? fmt.usd(p.annualReturn) : "—" }),
        td("v-ledger__td--right tnum v-ledger__payback", {
          text: isFinite(p.paybackMonths) ? paybackLabel(p.paybackMonths) : "—",
        }),
        td("v-ledger__td--right tnum v-ledger__roi", { class: "text-" + roiTone, text: fmt.signedPct(p.roi, 0) }),
        td("v-ledger__td--left",
          el("span.chip", { class: "chip--" + st.tone + " v-ledger__status", text: st.label })),
      ];
      for (const c of cells) tr.appendChild(c);

      const toggle = () => { expandedId = isOpen ? null : run.id; renderTable(); restoreFocus(run.id); };
      cleanups.push(addListener(tr, "click", toggle));
      cleanups.push(addListener(tr, "keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
      }));
      tr.dataset.runId = run.id;
      return tr;
    }

    function detailFor(run, p) {
      const tr = el("tr.v-ledger__detailrow");
      const cell = el("td.v-ledger__detailcell", { colspan: "12" });

      // tok/s before → after bars
      const tpsBars = viz.bars(
        [run.tpsBefore, run.tpsAfter],
        { height: 60, width: 180, tones: ["cyan", "jade"], labels: ["before", "after"], format: (n) => fmt.rate(n, 0) }
      );

      const speedup = run.tpsBefore > 0 ? run.tpsAfter / run.tpsBefore : 0;

      const metric = (label, value, tone) => el("div.v-ledger__metric",
        el("span.v-ledger__metric-label", { text: label }),
        el("span.v-ledger__metric-value.tnum", { class: tone ? "text-" + tone : null, text: value }),
      );

      const cmd = trainCommand(run);
      const copyBtn = el("button.v-ledger__copy.btn.btn--ghost", {
        type: "button", aria: { label: "Copy train command" },
      }, icon("copy", { size: 14 }), el("span", { text: "Copy" }));
      cleanups.push(addListener(copyBtn, "click", (e) => {
        e.stopPropagation();
        try {
          navigator.clipboard?.writeText(cmd);
          toast?.("Train command copied", "gold");
        } catch { toast?.("Copy unavailable", "info"); }
      }));

      const inner = el("div.v-ledger__detail",
        el("div.v-ledger__detail-cols",
          // economics column
          el("div.v-ledger__detail-block",
            el("div.v-ledger__detail-blockhead",
              el("span.v-ledger__detail-blocktitle", { text: "Economics" }),
              el("span.chip.chip--demo", { text: "projected" }),
            ),
            el("div.v-ledger__metrics",
              metric("Capital", fmt.usd(p.cost)),
              metric("Monthly saving", p.monthly > 0 ? fmt.usd(p.monthly) : "—", fmt.tone(p.monthly)),
              metric("Payback", isFinite(p.paybackMonths) ? paybackLabel(p.paybackMonths) : "never", isFinite(p.paybackMonths) ? "jade" : "loss"),
              metric("1-yr return", p.annualReturn > 0 ? fmt.usd(p.annualReturn) : "—", fmt.tone(p.annualReturn)),
              metric("ROI", fmt.signedPct(p.roi, 0), p.roi >= 0 ? "jade" : "loss"),
              metric("$/tok saved", p.savingPerTok > 0 ? "$" + p.savingPerTok.toFixed(7) : "—", fmt.tone(p.savingPerTok)),
            ),
          ),
          // decode-yield column
          el("div.v-ledger__detail-block",
            el("div.v-ledger__detail-blockhead",
              el("span.v-ledger__detail-blocktitle", { text: "Decode yield" }),
            ),
            el("div.v-ledger__tps",
              el("div.v-ledger__tps-chart", tpsBars),
              el("div.v-ledger__tps-stats",
                metric("Before", fmt.rate(run.tpsBefore), "cyan"),
                metric("After", fmt.rate(run.tpsAfter), "jade"),
                metric("Speed-up", speedup > 0 ? speedup.toFixed(2) + "×" : "—", speedup > 1 ? "jade" : "loss"),
                metric("Acceptance", fmt.pct(run.acceptance ?? 0, 0), (run.acceptance ?? 0) > 0 ? "jade" : "loss"),
              ),
            ),
          ),
        ),
        // note
        el("div.v-ledger__detail-note.surface",
          icon("info", { size: 15, class: "v-ledger__note-icon" }),
          el("p", { text: run.note || "" }),
        ),
        // equivalent command
        el("div.v-ledger__cmd",
          el("div.v-ledger__cmd-head",
            el("span.v-ledger__cmd-label", { text: "Equivalent command" }),
            copyBtn,
          ),
          el("code.v-ledger__cmd-code.mono", { text: cmd }),
        ),
      );

      cell.appendChild(inner);
      tr.appendChild(cell);
      // let motion lift it in
      try { motion?.enter?.(inner); } catch {}
      return tr;
    }

    // restore keyboard focus to the toggled row after a re-render
    function restoreFocus(runId) {
      const r = tableWrap.querySelector('[data-run-id="' + cssEscape(runId) + '"]');
      if (r && typeof r.focus === "function") { try { r.focus(); } catch {} }
    }

    // ── render the modeller ───────────────────────────────────────────────────
    function renderModeller() {
      clearNode(modeller);

      const fields = {
        gpuHours: { label: "GPU-hours", value: 16, min: 0.5, step: 0.5 },
        gpuRate: { label: "$ / GPU-hr", value: gpuUsdPerHr, min: 0.1, step: 0.1 },
        gain: { label: "Expected tok/s gain (×)", value: 3.5, min: 1, step: 0.1 },
        monthlyTokens: { label: "Expected monthly tokens (M)", value: 480, min: 1, step: 10 },
      };
      const inputs = {};
      const fieldEls = Object.entries(fields).map(([key, f]) => {
        const input = el("input.v-ledger__input.tnum", {
          type: "number",
          value: String(f.value),
          min: String(f.min),
          step: String(f.step),
          inputmode: "decimal",
          aria: { label: f.label },
        });
        inputs[key] = input;
        cleanups.push(addListener(input, "input", recompute));
        return el("label.v-ledger__field",
          el("span.v-ledger__field-label", { text: f.label }),
          input,
        );
      });

      // live read-outs
      const outMonthly = el("span.v-ledger__out-figure.tnum", { text: "—" });
      const outPayback = el("span.v-ledger__out-figure.tnum", { text: "—" });
      const outRoi = el("span.v-ledger__out-figure.tnum", { text: "—" });

      const out = (label, figureEl) => el("div.v-ledger__out",
        el("span.v-ledger__out-label", { text: label }),
        figureEl,
      );

      const baselineTps = 18.4; // plain decode reference for the modeller

      function model() {
        const gpuHours = num(inputs.gpuHours.value, 0);
        const rate = num(inputs.gpuRate.value, 0);
        const gain = num(inputs.gain.value, 1);
        const monthlyTokens = num(inputs.monthlyTokens.value, 0) * 1e6;
        const run = {
          gpuHours, tpsBefore: baselineTps, tpsAfter: baselineTps * gain,
          acceptance: 1, monthlyTokens,
        };
        return { p: project(run, rate), gpuHours, rate, gain, monthlyTokens };
      }

      function recompute() {
        const { p } = model();
        outMonthly.textContent = p.monthly > 0 ? fmt.usd(p.monthly) : "—";
        outMonthly.className = "v-ledger__out-figure tnum text-" + fmt.tone(p.monthly);
        outPayback.textContent = isFinite(p.paybackMonths) ? paybackLabel(p.paybackMonths) : "never";
        outPayback.className = "v-ledger__out-figure tnum text-" + (isFinite(p.paybackMonths) ? "jade" : "loss");
        outRoi.textContent = fmt.signedPct(p.roi, 0);
        outRoi.className = "v-ledger__out-figure tnum text-" + (p.roi >= 0 ? "jade" : "loss");
      }

      const addBtn = el("button.v-ledger__add.btn.btn--gold", { type: "submit" },
        icon("plus", { size: 16 }), el("span", { text: "Add to ledger" }));

      cleanups.push(addListener(modeller, "submit", (e) => {
        e.preventDefault();
        const m = model();
        const newRun = {
          id: "run-model-" + Date.now(),
          date: new Date().toISOString().slice(0, 10),
          name: "Modelled head · " + m.gain.toFixed(1) + "× draft",
          host: "gh200",
          base: "Qwen3.5-27B",
          phase: 2,
          heads: 1,
          tokensTrained: Math.round(m.monthlyTokens * 0.004) || 1e9,
          gpuHours: m.gpuHours,
          tpsBefore: baselineTps,
          tpsAfter: baselineTps * m.gain,
          acceptance: 1,
          monthlyTokens: m.monthlyTokens,
          status: "queued",
          projected: true,
          note: "Modelled investment — projected from " + m.gain.toFixed(1) + "× decode gain on " + m.gpuHours + " GPU-hours at $" + m.rate.toFixed(2) + "/hr. Not yet run.",
        };
        runs = runs.concat([newRun]);
        try { store.set("runs", runs); } catch {}
        expandedId = newRun.id;
        renderSummary();
        renderTable();
        try { toast?.("Modelled run added to the ledger", "gold"); } catch {}
        const r = tableWrap.querySelector('[data-run-id="' + cssEscape(newRun.id) + '"]');
        if (r) { try { motion?.pulse?.(r, "gold"); } catch {} try { r.scrollIntoView({ block: "nearest", behavior: motionOn ? "smooth" : "auto" }); } catch {} }
      }));

      modeller.appendChild(el("div.v-ledger__modeller-head",
        icon("calc", { size: 16, class: "v-ledger__modeller-icon" }),
        el("h2.v-ledger__modeller-title", { text: "Model a new investment" }),
        el("span.chip.chip--demo", { text: "projection" }),
      ));
      modeller.appendChild(el("p.v-ledger__modeller-sub.text-muted", {
        text: "Spend GPU-hours to buy a faster decoder; the tok/s gain pays back in $/token saved over the model's serving life.",
      }));
      modeller.appendChild(el("div.v-ledger__fields", ...fieldEls));
      modeller.appendChild(el("div.v-ledger__outs",
        out("Projected monthly savings", outMonthly),
        out("Payback period", outPayback),
        out("1-yr ROI", outRoi),
      ));
      modeller.appendChild(addBtn);

      recompute();
    }

    // ── assemble ─────────────────────────────────────────────────────────────
    view.appendChild(summaryBand);
    view.appendChild(tableWrap);
    view.appendChild(modeller);
    root.appendChild(view);

    renderSummary();
    renderTable();
    renderModeller();

    // gentle reveal of the three sections
    try { motion?.stagger?.([summaryBand, tableWrap, modeller], (n) => motion.enter(n), { delay: 70 }); } catch {}

    // react to pricing changes from other views (GPU $/hr drives every figure)
    cleanups.push(store.subscribe("pricing", (pr) => {
      const next = Number(pr?.gpuUsdPerHr);
      if (next > 0 && next !== gpuUsdPerHr) {
        gpuUsdPerHr = next;
        renderSummary();
        renderTable();
        renderModeller();
      }
    }));

    // ── cleanup ────────────────────────────────────────────────────────────
    return () => {
      for (const fn of cleanups) { try { fn(); } catch {} }
    };
  },
};

// ── helpers ──────────────────────────────────────────────────────────────────

// payback months → a wealth-statement label (e.g. "3.2 mo", "1.4 yr").
function paybackLabel(months) {
  if (!isFinite(months)) return "—";
  if (months < 1) return (months * 30).toFixed(0) + " d";
  if (months < 18) return months.toFixed(1) + " mo";
  return (months / 12).toFixed(1) + " yr";
}

function num(v, fallback) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

// minimal CSS.escape fallback for our id selectors (ids are ASCII-safe already).
function cssEscape(s) {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(s);
  return String(s).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

// local DOM helpers (no innerHTML; pure additive)
function addListener(node, ev, fn, opts) {
  node.addEventListener(ev, fn, opts);
  return () => node.removeEventListener(ev, fn, opts);
}
function clearNode(node) { while (node.firstChild) node.removeChild(node.firstChild); return node; }
