// viz/flow.js — sankey-style flow with gold ribbons (tokens → value → savings).
// flow({nodes,links,width,height,format})
//   nodes: [{id,label,tone?}]
//   links: [{source,target,value,tone?}]   (source/target are node ids or indices)
// Layout is computed here: nodes are placed in columns by longest-path depth,
// vertically packed proportional to throughput. Ribbons are smooth cubic Béziers.
import {
  svg, html, toneVar, TONE_CYCLE, isNum, uid, tween, lerp, clamp, defaultFormat,
} from "./util.js";

export function flow(opts = {}) {
  const state = {
    nodes: (opts.nodes || []).map((n, i) => ({ ...n, _i: i })),
    links: (opts.links || []).map((l) => ({ ...l })),
    w: isNum(opts.width) ? opts.width : 360,
    h: isNum(opts.height) ? opts.height : 200,
    format: typeof opts.format === "function" ? opts.format : defaultFormat,
  };

  const svgEl = svg("svg", {
    class: "viz-flow-svg", viewBox: `0 0 ${state.w} ${state.h}`,
    preserveAspectRatio: "xMidYMid meet",
  });
  const ribbonG = svg("g", { class: "viz-flow-ribbons" });
  const nodeG = svg("g", { class: "viz-flow-nodes" });
  svgEl.appendChild(ribbonG);
  svgEl.appendChild(nodeG);
  const root = html("figure.viz.viz-flow", { role: "img" }, svgEl);

  // resolve a node ref (id or index) to index
  const idx = (ref) => {
    if (typeof ref === "number") return ref;
    const f = state.nodes.findIndex((n) => n.id === ref);
    return f;
  };

  // ── layout ──────────────────────────────────────────────────────────────
  function computeLayout() {
    const N = state.nodes.length;
    if (!N) return { columns: [], nodeBox: [], ribbons: [] };

    const links = state.links
      .map((l) => ({ s: idx(l.source), t: idx(l.target), value: isNum(l.value) ? Math.max(0, l.value) : 0, tone: l.tone, raw: l }))
      .filter((l) => l.s >= 0 && l.t >= 0 && l.s !== l.t);

    // depth by longest path from sources (handles DAGs; tolerates cycles by cap)
    const depth = new Array(N).fill(0);
    const out = Array.from({ length: N }, () => []);
    const inc = Array.from({ length: N }, () => []);
    links.forEach((l, li) => { out[l.s].push(li); inc[l.t].push(li); });
    for (let pass = 0; pass < N; pass++) {
      let changed = false;
      for (const l of links) {
        if (depth[l.t] < depth[l.s] + 1) { depth[l.t] = depth[l.s] + 1; changed = true; }
      }
      if (!changed) break;
    }
    const maxDepth = Math.max(0, ...depth);

    // throughput per node = max(in,out) so node height reflects volume
    const inflow = new Array(N).fill(0);
    const outflow = new Array(N).fill(0);
    links.forEach((l) => { outflow[l.s] += l.value; inflow[l.t] += l.value; });
    const through = state.nodes.map((_, i) => Math.max(inflow[i], outflow[i], 0));

    // group nodes by column
    const columns = Array.from({ length: maxDepth + 1 }, () => []);
    state.nodes.forEach((n, i) => columns[depth[i]].push(i));

    const PADX = 6, PADY = 12;
    const nodeW = 12;
    const colCount = maxDepth + 1;
    const usableW = state.w - PADX * 2 - nodeW;
    const colGap = colCount > 1 ? usableW / maxDepth : 0;
    const usableH = state.h - PADY * 2;
    const nodeGap = 10;

    // vertical scale: pick the column with largest total throughput
    let maxColSum = 1;
    for (const col of columns) {
      const sum = col.reduce((a, i) => a + through[i], 0) + Math.max(0, col.length - 1) * 0 /*gap handled below*/;
      if (sum > maxColSum) maxColSum = sum;
    }
    // account for gaps in the densest column when scaling
    let densest = columns[0] || [];
    for (const col of columns) {
      if (col.reduce((a, i) => a + through[i], 0) > densest.reduce((a, i) => a + through[i], 0)) densest = col;
    }
    const gapTotal = Math.max(0, (densest.length - 1)) * nodeGap;
    const scale = (usableH - gapTotal) / maxColSum;

    const nodeBox = new Array(N);
    columns.forEach((col, c) => {
      // order nodes within column by id index for stable layout
      const ordered = col.slice().sort((a, b) => a - b);
      const sumH = ordered.reduce((a, i) => a + Math.max(2, through[i] * scale), 0) + Math.max(0, ordered.length - 1) * nodeGap;
      let y = PADY + (usableH - sumH) / 2;
      const x = PADX + c * colGap;
      for (const i of ordered) {
        const hgt = Math.max(2, through[i] * scale);
        nodeBox[i] = { x, y, w: nodeW, h: hgt, _outY: y, _inY: y, through: through[i], depth: c };
        y += hgt + nodeGap;
      }
    });

    // build ribbons; track per-node running offset on each side
    const ribbons = links.map((l) => {
      const a = nodeBox[l.s], b = nodeBox[l.t];
      if (!a || !b) return null;
      const thick = Math.max(1, l.value * scale);
      const y0 = a._outY; a._outY += thick;
      const y1 = b._inY; b._inY += thick;
      const x0 = a.x + a.w, x1 = b.x;
      return { x0, y0, x1, y1, thick, value: l.value, tone: l.tone, s: l.s, t: l.t };
    }).filter(Boolean);

    return { columns, nodeBox, ribbons, maxDepth };
  }

  const ribbonPath = (r, grow = 1) => {
    const mx = (r.x0 + r.x1) / 2;
    const t = r.thick * grow;
    const yTop0 = r.y0, yTop1 = r.y1;
    const yBot0 = r.y0 + t, yBot1 = r.y1 + t;
    return [
      `M ${r.x0.toFixed(2)} ${yTop0.toFixed(2)}`,
      `C ${mx.toFixed(2)} ${yTop0.toFixed(2)} ${mx.toFixed(2)} ${yTop1.toFixed(2)} ${r.x1.toFixed(2)} ${yTop1.toFixed(2)}`,
      `L ${r.x1.toFixed(2)} ${yBot1.toFixed(2)}`,
      `C ${mx.toFixed(2)} ${yBot1.toFixed(2)} ${mx.toFixed(2)} ${yBot0.toFixed(2)} ${r.x0.toFixed(2)} ${yBot0.toFixed(2)}`,
      "Z",
    ].join(" ");
  };

  let stop = null;
  let lay = computeLayout();

  function build() {
    while (ribbonG.firstChild) ribbonG.removeChild(ribbonG.firstChild);
    while (nodeG.firstChild) nodeG.removeChild(nodeG.firstChild);

    lay.ribbons.forEach((r) => {
      const gid = uid("fl-grad");
      const sTone = toneVar(r.tone || state.nodes[r.s].tone || "gold");
      const tTone = toneVar(r.tone || state.nodes[r.t].tone || "gold");
      ribbonG.appendChild(
        svg("defs", null,
          svg("linearGradient", { id: gid, x1: "0%", y1: "0%", x2: "100%", y2: "0%" },
            svg("stop", { offset: "0%", "stop-color": sTone, "stop-opacity": "0.55" }),
            svg("stop", { offset: "100%", "stop-color": tTone, "stop-opacity": "0.42" }),
          ),
        ),
      );
      const p = svg("path", { class: "viz-flow-ribbon", fill: `url(#${gid})`, d: ribbonPath(r, 1) });
      p._r = r;
      ribbonG.appendChild(p);
    });

    lay.nodeBox.forEach((box, i) => {
      if (!box) return;
      const n = state.nodes[i];
      const tone = toneVar(n.tone || TONE_CYCLE[box.depth % TONE_CYCLE.length]);
      const rect = svg("rect", {
        class: "viz-flow-node", x: box.x, y: box.y, width: box.w, height: box.h,
        rx: 2.5, fill: tone,
      });
      rect.style.setProperty("--viz-tone", tone);
      nodeG.appendChild(rect);
      if (n.label) {
        const onRight = box.depth === lay.maxDepth;
        nodeG.appendChild(svg("text", {
          class: "viz-flow-label", x: onRight ? box.x - 6 : box.x + box.w + 6,
          y: box.y + box.h / 2, "text-anchor": onRight ? "end" : "start",
          "dominant-baseline": "central",
        }, n.label));
      }
    });
  }

  const aria = () => {
    const links = state.links.filter((l) => isNum(l.value));
    if (!state.nodes.length) { root.setAttribute("aria-label", "Flow diagram: no data."); return; }
    const parts = links.slice(0, 6).map((l) => {
      const s = state.nodes[idx(l.source)], t = state.nodes[idx(l.target)];
      return `${(s && s.label) || l.source} to ${(t && t.label) || l.target}: ${state.format(l.value)}`;
    });
    root.setAttribute("aria-label", `Flow diagram with ${state.nodes.length} stages: ${parts.join("; ")}.`);
  };

  build();
  aria();
  // draw-in: ribbons grow thickness, nodes fade
  requestAnimationFrame(() => {
    stop && stop();
    const paths = Array.from(ribbonG.querySelectorAll(".viz-flow-ribbon"));
    stop = tween(760, (t) => {
      paths.forEach((p) => p.setAttribute("d", ribbonPath(p._r, t)));
      nodeG.style.opacity = `${clamp(t * 1.3, 0, 1)}`;
    }, () => paths.forEach((p) => p.setAttribute("d", ribbonPath(p._r, 1))));
  });

  root.update = (next = {}) => {
    if (next.nodes) state.nodes = next.nodes.map((n, i) => ({ ...n, _i: i }));
    if (next.links) state.links = next.links.map((l) => ({ ...l }));
    const prev = lay;
    lay = computeLayout();
    aria();
    // if topology matches, tween ribbon geometry; otherwise rebuild
    const sameTopology = prev.ribbons.length === lay.ribbons.length &&
      prev.nodeBox.length === lay.nodeBox.length;
    build();
    stop && stop();
    if (sameTopology) {
      const paths = Array.from(ribbonG.querySelectorAll(".viz-flow-ribbon"));
      const fromR = prev.ribbons;
      stop = tween(460, (t) => {
        paths.forEach((p, i) => {
          const a = fromR[i], b = p._r;
          if (!a) return;
          const mix = { x0: lerp(a.x0, b.x0, t), y0: lerp(a.y0, b.y0, t), x1: lerp(a.x1, b.x1, t), y1: lerp(a.y1, b.y1, t), thick: lerp(a.thick, b.thick, t) };
          p.setAttribute("d", ribbonPath(mix, 1));
        });
      });
    }
    return root;
  };
  root.destroy = () => stop && stop();
  return root;
}
