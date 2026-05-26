// views/pipeline.js — "Pipeline": the embedded MTP pipeline as a LIVING map.
//
// qwentize encodes the whole MTP-on-3.6 flow as ordered stages and shows which
// are done, and where each runs. This view renders that as a three-machine
// SWIMLANE diagram — TRAIN (M4/mac), CONVERT+SERVE (this box), HuggingFace
// (model exchange) — with the artifacts flowing between lanes as molten-gold
// ribbons. It echoes the CLI motif "fire ahead, verify behind": gold "fire
// ahead" stages, cyan "verify behind" taps, jade once the chain reaches them.
//
// Stages + statuses mirror pipeline.go / README's "embedded pipeline": stage 1
// (pull base) is done; the rest pend. A DEMO Run/Resume control animates
// progression through pending stages with a JS timer — we don't execute the
// real pipeline here, so anything synthetic is tagged chip--demo.
//
// Owns ONLY this file and css/pipeline.css. Vanilla, no deps, offline. DOM via
// ctx.el; the diagram is SVG. No innerHTML of untrusted text.
// Export shape frozen: { id:'pipeline', title:'Pipeline', icon:'flow',
// nav:true, order:6, async mount(root, ctx){...} }.

// ── The three machines (swimlanes) ───────────────────────────────────────────
// Ordered top→bottom. Each stage names the lane it runs on by id.
const LANES = [
  { id: "hf", title: "HuggingFace", sub: "model exchange", tone: "cyan" },
  { id: "m4", title: "Train · M4 / mac", sub: "trains the MTP head (MPS)", tone: "gold" },
  { id: "box", title: "Convert + Serve · this box", sub: "convert, verify, build, tune, serve", tone: "jade" },
];

// ── The 8 ordered stages — EXACTLY the README / pipeline.go embedded pipeline ─
// `lane`   which swimlane it lives in.
// `verify` a "verify behind" (cyan) stage vs a "fire ahead" (gold) stage.
// `status` seeded to match the README: stage 1 done, the rest pending.
// `cmd`    the equivalent `qwentize` command (copyable in the detail drawer).
const SEED_STAGES = [
  {
    n: 1, lane: "hf", title: "pull base", where: "HF → box", verify: false,
    status: "done",
    desc: "Pull the fp16 base model from HuggingFace onto this box. 3.5 carries the mtp.* head; 3.6 does not.",
    cmd: "qwentize pull Qwen/Qwen3.6-27B --dir ~/models/q36-hf",
  },
  {
    n: 2, lane: "m4", title: "train MTP head — text-only, MPS", where: "M4 (mac)", verify: false,
    status: "pending",
    desc: "Train a single NextN head on the M4's unified memory via MPS. Text-only — 3.6 is a VLM, but the head is a text artifact.",
    cmd: "qwentize train --base Qwen/Qwen3.6-27B --heads 1 --text-only --device mps --go",
  },
  {
    n: 3, lane: "m4", title: "transfer head → box", where: "M4 → box", verify: false,
    status: "pending",
    desc: "Move the trained head.safetensors from the M4 to this box over ssh, ready to fold into the GGUF.",
    cmd: "qwentize transfer mac:~/checkpoints/mtp/ ~/models/mtp-head/",
  },
  {
    n: 4, lane: "box", title: "convert base+head → GGUF + quantize", where: "box", verify: false,
    status: "pending",
    desc: "Fold base + head into one head-bearing GGUF and quantize. The NextN head must land as block 64 — convert checks it.",
    cmd: "qwentize convert ~/models/q36-hf --quant Q4_K_M",
  },
  {
    n: 5, lane: "box", title: "verify head", where: "box", verify: true,
    status: "pending",
    desc: "Verify behind: inspect the GGUF and confirm the mtp.* head is present before wasting a build. MTP head: YES.",
    cmd: "qwentize inspect ~/models/q36-hf-Q4_K_M.gguf",
  },
  {
    n: 6, lane: "box", title: "build llama-mtp-speculative", where: "box", verify: false,
    status: "pending",
    desc: "Patch llama.cpp with the quivent fork and build the llama-mtp-speculative binary (CUDA on this box).",
    cmd: "qwentize patch",
  },
  {
    n: 7, lane: "box", title: "tune MTP chain", where: "box", verify: true,
    status: "pending",
    desc: "Verify behind: sweep KMAX × THRESH to find the sweet spot. Single-head MTP can sit below plain decode until tuned.",
    cmd: "qwentize tune ~/models/q36-hf-Q4_K_M.gguf",
  },
  {
    n: 8, lane: "box", title: "serve", where: "box", verify: false,
    status: "pending",
    desc: "Serve the head-bearing GGUF with flash-attention. Fire ahead, verify behind — at speed.",
    cmd: "qwentize serve ~/models/q36-hf-Q4_K_M.gguf --fa",
  },
];

// ── Artifact ribbons between lanes (the cross-machine flow) ───────────────────
// Each ribbon ties a producing stage to a consuming stage; activates (glows)
// once its source stage is done. Reduced-motion: rendered as a static arrow.
const RIBBONS = [
  { from: 1, to: 4, label: "base (fp16)", lanes: ["hf", "box"] },
  { from: 2, to: 3, label: "head.safetensors", lanes: ["m4", "m4"] },
  { from: 3, to: 4, label: "head → box", lanes: ["m4", "box"] },
];

// DEMO progression cadence — how long each pending stage "runs" before landing.
const STEP_MS = 1400;

export default {
  id: "pipeline",
  title: "Pipeline",
  icon: "flow",
  nav: true,
  order: 6,

  async mount(root, ctx) {
    const { el, icon, toast, motion } = ctx;
    const cleanups = [];
    const addCleanup = (fn) => { if (typeof fn === "function") cleanups.push(fn); };

    // Working copy of stage state (mutated by the demo runner). Demo→real later
    // becomes a store/api feed; the render layer only reads from here.
    const stages = SEED_STAGES.map((s) => ({ ...s }));
    let runTimer = null;
    let selected = null; // currently expanded stage number

    // ── Header ──────────────────────────────────────────────────────────────
    const header = el("header.v-pipeline__header",
      el("div.v-pipeline__heading",
        el("h1.v-pipeline__title", { text: "Pipeline" }),
        el("p.v-pipeline__tagline",
          el("span.v-pipeline__arrow", { aria: { hidden: "true" }, text: "»»———→" }),
          el("span", { text: "fire ahead, verify behind" }),
        ),
        el("p.v-pipeline__sub.text-muted", {
          text: "The embedded MTP pipeline — train the head on the M4, convert + serve on this box.",
        }),
      ),
      el("div.v-pipeline__headmeta",
        el("span.chip.chip--demo", { text: "demo data" }),
      ),
    );

    // ── Controls: Run / Resume from stage N + Reset ───────────────────────────
    const resumeSelect = el("select.v-pipeline__select", {
      aria: { label: "resume from stage" },
    });
    const progressNote = el("span.v-pipeline__prognote.text-faint.tnum", { aria: { live: "polite" } });

    const runBtn = el("button.btn.btn--gold.v-pipeline__run", {
      type: "button",
      on: { click: () => toggleRun() },
    }, icon("bolt", { size: 16 }), el("span.v-pipeline__runlbl", { text: "Run" }));

    const resetBtn = el("button.btn.btn--ghost.v-pipeline__reset", {
      type: "button",
      on: { click: () => resetRun() },
    }, icon("refresh", { size: 16 }), el("span", { text: "Reset" }));

    const controls = el("section.card.v-pipeline__controls",
      el("div.v-pipeline__controlsmain",
        runBtn,
        el("label.v-pipeline__resumewrap",
          el("span.v-pipeline__resumelbl.text-faint", { text: "resume from" }),
          resumeSelect,
        ),
        resetBtn,
      ),
      el("div.v-pipeline__controlsmeta",
        el("span.chip.chip--demo", { text: "simulated" }),
        progressNote,
      ),
    );

    // ── The living swimlane diagram (SVG) ─────────────────────────────────────
    const diagram = el("section.card.v-pipeline__map",
      el("div.v-pipeline__maphead",
        el("h2.v-pipeline__cardtitle", { text: "Three-machine topology" }),
        el("div.v-pipeline__legend", { aria: { hidden: "true" } },
          legendItem(el, "done", "done"),
          legendItem(el, "running", "running"),
          legendItem(el, "pending", "pending"),
          legendItem(el, "verify", "verify behind"),
        ),
      ),
      buildSvgWrap(el),
    );
    const svgWrap = diagram.querySelector(".v-pipeline__svgwrap");

    // ── Stage list (the accessible text alternative + click-to-detail) ────────
    const stageList = el("ol.v-pipeline__stages", {
      aria: { label: "MTP pipeline stages, in order" },
    });

    const detail = el("section.card.v-pipeline__detail", { aria: { live: "polite" } });

    const listCard = el("section.card.v-pipeline__listcard",
      el("h2.v-pipeline__cardtitle", { text: "Stages" }),
      el("p.v-pipeline__cardsub.text-muted", {
        text: "Select a stage for its description and the equivalent qwentize command.",
      }),
      stageList,
    );

    // ── Assemble ──────────────────────────────────────────────────────────────
    const view = el("section.v-pipeline",
      header,
      controls,
      diagram,
      el("div.v-pipeline__split", listCard, detail),
    );
    root.appendChild(view);

    // gentle staged entrance (motion lib gates reduced-motion)
    motion.stagger(
      [header, controls, diagram, listCard, detail],
      (e) => motion.enter(e),
      { delay: 55 },
    );

    // ── Render functions (read `stages`, write DOM) ───────────────────────────
    function renderResumeOptions() {
      while (resumeSelect.firstChild) resumeSelect.removeChild(resumeSelect.firstChild);
      const firstPending = stages.find((s) => s.status !== "done");
      for (const s of stages) {
        const opt = el("option", { value: String(s.n) }, `${s.n}. ${s.title}`);
        if (firstPending && s.n === firstPending.n) opt.selected = true;
        resumeSelect.appendChild(opt);
      }
      if (!firstPending) resumeSelect.value = String(stages.length);
    }

    function renderList() {
      while (stageList.firstChild) stageList.removeChild(stageList.firstChild);
      for (const s of stages) {
        const lane = laneOf(s.lane);
        const item = el(
          `li.v-pipeline__stage.is-${s.status}` + (s.verify ? ".is-verify" : "") +
            (selected === s.n ? ".is-selected" : ""),
          { dataset: { stage: String(s.n) } },
          el("button.v-pipeline__stagebtn", {
            type: "button",
            aria: {
              expanded: selected === s.n ? "true" : "false",
              label: `Stage ${s.n}, ${s.title}, on ${lane.title}, ${statusWord(s.status)}`,
            },
            on: { click: () => selectStage(s.n) },
          },
            el("span.v-pipeline__statusdot", { aria: { hidden: "true" } }, statusGlyph(el, s.status)),
            el("span.v-pipeline__stagenum.tnum", { text: String(s.n) }),
            el("span.v-pipeline__stagebody",
              el("span.v-pipeline__stagetitle", { text: s.title }),
              el("span.v-pipeline__stagemeta",
                el("span.v-pipeline__stagewhere.text-faint", { text: s.where }),
                s.verify ? el("span.v-pipeline__tap", { text: "verify behind" }) : null,
              ),
            ),
            el("span.v-pipeline__stagestatus", { text: statusWord(s.status) }),
          ),
        );
        stageList.appendChild(item);
      }
    }

    function renderDetail() {
      while (detail.firstChild) detail.removeChild(detail.firstChild);
      const s = stages.find((x) => x.n === selected);
      if (!s) {
        detail.appendChild(el("div.v-pipeline__detailempty",
          el("p.text-muted", { text: "Select a stage to see what it does and the command behind it." }),
        ));
        return;
      }
      const lane = laneOf(s.lane);
      const cmdField = el("code.v-pipeline__cmd", { text: s.cmd });
      const copyBtn = el("button.btn.btn--ghost.v-pipeline__copy", {
        type: "button",
        aria: { label: "copy command" },
        on: { click: () => copyCmd(s.cmd, copyBtn) },
      }, icon("copy", { size: 15 }), el("span.v-pipeline__copylbl", { text: "Copy" }));

      detail.appendChild(el("div.v-pipeline__detailbody",
        el("div.v-pipeline__detailhead",
          el("span.v-pipeline__detailnum.tnum", { text: String(s.n) }),
          el("div.v-pipeline__detailtitles",
            el("h3.v-pipeline__detailtitle", { text: s.title }),
            el("div.v-pipeline__detailchips",
              el(`span.chip.chip--${lane.tone}`, { text: lane.title }),
              el(`span.chip.chip--${statusTone(s.status)}`, { text: statusWord(s.status) }),
              s.verify
                ? el("span.chip.chip--cyan", { text: "verify behind" })
                : el("span.chip.chip--gold", { text: "fire ahead" }),
            ),
          ),
        ),
        el("p.v-pipeline__detaildesc", { text: s.desc }),
        el("div.v-pipeline__cmdrow",
          el("span.v-pipeline__cmdlbl.text-faint", { text: "command" }),
          el("div.v-pipeline__cmdfield", cmdField, copyBtn),
        ),
      ));
    }

    function renderProgress() {
      const done = stages.filter((s) => s.status === "done").length;
      const running = stages.some((s) => s.status === "running");
      progressNote.textContent =
        `${done}/${stages.length} done` + (running ? " · running" : "");
    }

    function selectStage(n) {
      selected = selected === n ? null : n;
      renderList();
      renderDetail();
    }

    // ── The SVG diagram (rebuilt on every state change; cheap, 8 nodes) ────────
    function redrawSvg() {
      drawSwimlanes(el, svgWrap, stages, selectStage, selected, motion.prefersMotion());
    }

    // ── DEMO runner — animate progression through pending stages ──────────────
    function toggleRun() {
      if (runTimer) { stopRun(); return; }
      const from = clampStage(parseInt(resumeSelect.value, 10) || 1);
      startRun(from);
    }

    function startRun(from) {
      // Reset stages at/after `from` to pending so a resume re-runs them.
      for (const s of stages) {
        if (s.n >= from) s.status = "pending";
      }
      setRunning(true);
      advance(from);
    }

    function advance(n) {
      const s = stages.find((x) => x.n === n);
      if (!s) { stopRun(); toast("Pipeline complete (demo)", "jade"); return; }
      // Mark this stage running, then land it after STEP_MS.
      s.status = "running";
      paint();
      runTimer = setTimeout(() => {
        s.status = "done";
        paint();
        advance(n + 1);
      }, motion.prefersMotion() ? STEP_MS : 320);
    }

    function stopRun() {
      if (runTimer) { clearTimeout(runTimer); runTimer = null; }
      // Any stage left "running" reverts to pending (it didn't finish).
      for (const s of stages) if (s.status === "running") s.status = "pending";
      setRunning(false);
      paint();
    }

    function resetRun() {
      if (runTimer) { clearTimeout(runTimer); runTimer = null; }
      stages.forEach((s, i) => { s.status = SEED_STAGES[i].status; });
      selected = null;
      setRunning(false);
      paint();
      toast("Pipeline reset to seed", "info");
    }

    function setRunning(on) {
      runBtn.classList.toggle("is-running", on);
      const lbl = runBtn.querySelector(".v-pipeline__runlbl");
      if (lbl) lbl.textContent = on ? "Stop" : "Run";
      resumeSelect.disabled = on;
    }

    function paint() {
      renderResumeOptions();
      renderList();
      renderDetail();
      renderProgress();
      redrawSvg();
    }

    // initial paint
    paint();

    addCleanup(() => { if (runTimer) clearTimeout(runTimer); });

    return () => { for (const fn of cleanups) { try { fn(); } catch { /* ignore */ } } };
  },
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function laneOf(id) { return LANES.find((l) => l.id === id) || LANES[0]; }

function statusWord(s) {
  return s === "done" ? "done" : s === "running" ? "running" : "pending";
}
function statusTone(s) {
  return s === "done" ? "jade" : s === "running" ? "gold" : "demo";
}
function statusGlyph(el, s) {
  if (s === "done") return el("span", { text: "✓" });
  if (s === "running") return el("span", { text: "◌" });
  return el("span", { text: "○" });
}

function legendItem(el, kind, label) {
  return el(`span.v-pipeline__legitem.is-${kind}`,
    el("i.v-pipeline__legdot", { aria: { hidden: "true" } }),
    el("span", { text: label }),
  );
}

function clampStage(n) {
  if (isNaN(n) || n < 1) return 1;
  if (n > SEED_STAGES.length) return SEED_STAGES.length;
  return n;
}

async function copyCmd(cmd, btn) {
  const mark = () => {
    const lbl = btn.querySelector(".v-pipeline__copylbl");
    if (!lbl) return;
    const prev = lbl.textContent;
    lbl.textContent = "Copied";
    btn.classList.add("is-copied");
    setTimeout(() => { lbl.textContent = prev; btn.classList.remove("is-copied"); }, 1400);
  };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(cmd);
      mark();
      return;
    }
  } catch { /* fall through to legacy path */ }
  // Legacy fallback — works without the async clipboard API / over http.
  try {
    const ta = document.createElement("textarea");
    ta.value = cmd;
    ta.setAttribute("readonly", "");
    ta.style.position = "absolute";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    mark();
  } catch { /* clipboard unavailable — silent, the command is visible to copy by hand */ }
}

// ── SVG diagram ────────────────────────────────────────────────────────────────
// Coordinate system: a fixed 920 × 360 viewBox, lanes stacked vertically, stages
// laid out left→right by stage number within their lane's row. Ribbons curve
// between lanes. The whole thing scales responsively via CSS (width:100%).

const VB_W = 920;
const VB_H = 372;
const LANE_H = 104;
const LANE_GAP = 12;
const LANE_X = 12;
const LANE_W = VB_W - LANE_X * 2;
const NODE_W = 150;
const NODE_H = 58;
const COL0 = 196;        // first node column x (after lane label gutter)
const COL_STEP = 178;    // spacing between node columns

// Per-stage column index (0-based) — laid out so the flow reads left→right and
// the cross-lane ribbons make geometric sense.
const STAGE_COL = { 1: 0, 2: 0, 3: 1, 4: 2, 5: 3, 6: 4, 7: 5, 8: 6 };

function laneY(id) {
  const i = LANES.findIndex((l) => l.id === id);
  return 8 + i * (LANE_H + LANE_GAP);
}
function nodeX(n) { return COL0 + (STAGE_COL[n] || 0) * COL_STEP; }
function nodeCenter(s) {
  const ly = laneY(s.lane);
  return { x: nodeX(s.n) + NODE_W / 2, y: ly + LANE_H / 2 };
}

function buildSvgWrap(el) {
  // Wrapper holds the live SVG; drawSwimlanes fills it. The SVG itself carries
  // the aria-label; the stage <ol> elsewhere is the text alternative.
  return el("div.v-pipeline__svgwrap");
}

// svgEl — create an SVG-namespaced element directly. We do NOT route through
// ctx.el here because its tag whitelist does not cover every SVG tag we need
// (e.g. <marker>), and SVG must be created in the SVG namespace. The `el`
// param is accepted for signature symmetry but unused.
const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl(el, tag, attrs, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null) continue;
    node.setAttribute(k, v);
  }
  for (const c of children) {
    if (c == null || c === false || c === true) continue;
    node.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

function drawSwimlanes(el, wrap, stages, onSelect, selected, motionOn) {
  while (wrap.firstChild) wrap.removeChild(wrap.firstChild);

  const svg = svgEl(el, "svg", {
    class: "v-pipeline__svg",
    viewBox: `0 0 ${VB_W} ${VB_H}`,
    preserveAspectRatio: "xMidYMid meet",
    role: "img",
    "aria-label":
      "Three-machine MTP pipeline. HuggingFace exchanges the base model; the M4 " +
      "trains the head and transfers it to this box; this box converts, verifies, " +
      "builds, tunes and serves. The ordered stage list below is the text equivalent.",
  });

  const defs = svgEl(el, "defs", {});
  // Gold ribbon gradient.
  const grad = svgEl(el, "linearGradient", {
    id: "pl-aurum", x1: "0", y1: "0", x2: "1", y2: "0",
  },
    svgEl(el, "stop", { offset: "0%", "stop-color": "var(--gold-bright)" }),
    svgEl(el, "stop", { offset: "55%", "stop-color": "var(--gold)" }),
    svgEl(el, "stop", { offset: "100%", "stop-color": "var(--gold-deep)" }),
  );
  // Arrowhead marker for ribbons + the inline chain arrows.
  const marker = svgEl(el, "marker", {
    id: "pl-arrow", viewBox: "0 0 10 10", refX: "8", refY: "5",
    markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse",
  }, svgEl(el, "path", { d: "M0,0 L10,5 L0,10 z", fill: "var(--gold)" }));
  defs.appendChild(grad);
  defs.appendChild(marker);
  svg.appendChild(defs);

  // ── Lanes ──
  for (const lane of LANES) {
    const ly = laneY(lane.id);
    svg.appendChild(svgEl(el, "rect", {
      class: `v-pipeline__lane is-${lane.tone}`,
      x: LANE_X, y: ly, width: LANE_W, height: LANE_H, rx: 14,
    }));
    svg.appendChild(svgEl(el, "text", {
      class: `v-pipeline__lanelabel is-${lane.tone}`,
      x: LANE_X + 16, y: ly + 28,
    }, lane.title));
    svg.appendChild(svgEl(el, "text", {
      class: "v-pipeline__lanesub",
      x: LANE_X + 16, y: ly + 46,
    }, lane.sub));
  }

  // ── Sequence connectors (the quiver thread between consecutive stages) ──
  for (let i = 0; i < stages.length - 1; i++) {
    const a = stages[i], b = stages[i + 1];
    if (a.lane !== b.lane) continue; // cross-lane links are drawn as ribbons
    const ca = nodeCenter(a), cb = nodeCenter(b);
    const upstreamDone = a.status === "done";
    svg.appendChild(svgEl(el, "line", {
      class: "v-pipeline__thread" + (upstreamDone ? " is-live" : ""),
      x1: ca.x + NODE_W / 2, y1: ca.y,
      x2: cb.x - NODE_W / 2, y2: cb.y,
      "marker-end": "url(#pl-arrow)",
    }));
  }

  // ── Cross-lane artifact ribbons ──
  for (const r of RIBBONS) {
    const a = stages.find((s) => s.n === r.from);
    const b = stages.find((s) => s.n === r.to);
    if (!a || !b) continue;
    const ca = nodeCenter(a), cb = nodeCenter(b);
    const x1 = ca.x, y1 = a.lane === b.lane ? ca.y : laneEdgeY(a, b);
    const x2 = cb.x, y2 = b.lane === a.lane ? cb.y : laneEdgeY(b, a);
    const startX = ca.x + NODE_W / 2 - 8;
    const startY = ca.y;
    const endX = cb.x - NODE_W / 2 + 8;
    const endY = cb.y;
    const midY = (startY + endY) / 2;
    const d = `M ${startX} ${startY} C ${startX + 60} ${startY}, ${endX - 60} ${endY}, ${endX} ${endY}`;
    const active = a.status === "done";
    const g = svgEl(el, "g", { class: "v-pipeline__ribbon" + (active ? " is-active" : "") });
    // base path
    g.appendChild(svgEl(el, "path", {
      class: "v-pipeline__ribbonpath", d, "marker-end": "url(#pl-arrow)",
    }));
    // animated flow overlay (only when active AND motion allowed)
    if (active && motionOn) {
      g.appendChild(svgEl(el, "path", { class: "v-pipeline__ribbonflow", d }));
    }
    // label
    g.appendChild(svgEl(el, "text", {
      class: "v-pipeline__ribbonlabel" + (active ? " is-active" : ""),
      x: (startX + endX) / 2, y: midY - 8, "text-anchor": "middle",
    }, r.label));
    svg.appendChild(g);
    void x1; void y1; void x2; void y2; // geometry reserved for future routing
  }

  // ── Stage nodes ──
  for (const s of stages) {
    const x = nodeX(s.n);
    const y = laneY(s.lane) + (LANE_H - NODE_H) / 2 + 8;
    const g = svgEl(el, "g", {
      class: `v-pipeline__node is-${s.status}` +
        (s.verify ? " is-verify" : "") + (selected === s.n ? " is-selected" : ""),
      role: "button",
      tabindex: "0",
      "aria-label": `Stage ${s.n}: ${s.title}, ${statusWord(s.status)}`,
    });
    g.addEventListener("click", () => onSelect(s.n));
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(s.n); }
    });
    g.appendChild(svgEl(el, "rect", {
      class: "v-pipeline__noderect", x, y, width: NODE_W, height: NODE_H, rx: 12,
    }));
    // status badge
    g.appendChild(svgEl(el, "circle", {
      class: "v-pipeline__nodebadge", cx: x + 18, cy: y + 18, r: 11,
    }));
    g.appendChild(svgEl(el, "text", {
      class: "v-pipeline__nodebadgetext", x: x + 18, y: y + 22, "text-anchor": "middle",
    }, s.status === "done" ? "✓" : String(s.n)));
    // title (wrapped to two short lines)
    const lines = wrapLabel(s.title, 18);
    lines.slice(0, 2).forEach((ln, i) => {
      g.appendChild(svgEl(el, "text", {
        class: "v-pipeline__nodetitle", x: x + 36, y: y + 20 + i * 15,
      }, ln));
    });
    // where
    g.appendChild(svgEl(el, "text", {
      class: "v-pipeline__nodewhere", x: x + 36, y: y + NODE_H - 12,
    }, s.where));
    svg.appendChild(g);
  }

  wrap.appendChild(svg);
}

// laneEdgeY — y at the boundary between lane a's row and lane b's row (unused for
// the curve math but kept for clarity / future straight-edge routing).
function laneEdgeY(a, b) {
  const ya = laneY(a.lane), yb = laneY(b.lane);
  return ya < yb ? ya + LANE_H : ya;
}

// wrapLabel — naive word-wrap to fit a short node title into ~`max` chars/line.
function wrapLabel(text, max) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (!cur) { cur = w; continue; }
    if ((cur + " " + w).length <= max) cur += " " + w;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}
