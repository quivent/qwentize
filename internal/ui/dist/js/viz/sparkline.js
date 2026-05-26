// viz/sparkline.js — smooth area/line sparkline.
// sparkline(data=[], {tone='gold',fill=true,height=36,width=120,format})
import { svg, html, toneVar, cleanNums, smoothPath, uid, tween, lerpArr, isNum, defaultFormat } from "./util.js";

export function sparkline(data = [], opts = {}) {
  const state = {
    data: cleanNums(data),
    tone: opts.tone || "gold",
    fill: opts.fill !== false,
    h: isNum(opts.height) ? opts.height : 36,
    w: isNum(opts.width) ? opts.width : 120,
    format: typeof opts.format === "function" ? opts.format : defaultFormat,
  };
  const PAD = 2.5; // keep the stroke + endpoint dot off the edges
  const gid = uid("sp-grad");

  const defs = svg("defs", null,
    svg("linearGradient", { id: gid, x1: "0%", y1: "0%", x2: "0%", y2: "100%" },
      svg("stop", { offset: "0%", "stop-color": "var(--viz-tone)", "stop-opacity": "0.34" }),
      svg("stop", { offset: "100%", "stop-color": "var(--viz-tone)", "stop-opacity": "0" }),
    ),
  );
  const area = svg("path", { class: "viz-spark-area", fill: `url(#${gid})` });
  const line = svg("path", { class: "viz-spark-line", stroke: "var(--viz-tone)" });
  const dot = svg("circle", { class: "viz-spark-dot", r: 2.4, fill: "var(--viz-tone)" });

  const svgEl = svg("svg", {
    class: "viz-spark-svg", viewBox: `0 0 ${state.w} ${state.h}`,
    preserveAspectRatio: "none",
  }, defs, state.fill ? area : null, line, dot);
  svgEl.style.setProperty("--viz-tone", toneVar(state.tone));

  const root = html("figure.viz.viz-spark", { role: "img" }, svgEl);

  const pointsFor = (arr) => {
    const n = arr.length;
    if (!n) return [];
    let lo = Math.min(...arr), hi = Math.max(...arr);
    if (lo === hi) { lo -= 1; hi += 1; }
    const span = hi - lo;
    const innerW = state.w - PAD * 2;
    const innerH = state.h - PAD * 2;
    return arr.map((v, i) => [
      PAD + (n === 1 ? innerW / 2 : (i / (n - 1)) * innerW),
      PAD + innerH - ((v - lo) / span) * innerH,
    ]);
  };

  const draw = (arr) => {
    const pts = pointsFor(arr);
    if (!pts.length) {
      line.setAttribute("d", "");
      area.setAttribute("d", "");
      dot.style.opacity = "0";
      return;
    }
    const d = smoothPath(pts);
    line.setAttribute("d", d);
    if (state.fill) {
      area.setAttribute("d", `${d} L ${pts[pts.length - 1][0]} ${state.h} L ${pts[0][0]} ${state.h} Z`);
    }
    const last = pts[pts.length - 1];
    dot.setAttribute("cx", last[0].toFixed(2));
    dot.setAttribute("cy", last[1].toFixed(2));
    dot.style.opacity = "1";
  };

  const aria = () => {
    const a = state.data;
    if (!a.length) { root.setAttribute("aria-label", "Sparkline: no data."); return; }
    const first = a[0], last = a[a.length - 1];
    const dir = last > first ? "rising" : last < first ? "falling" : "flat";
    root.setAttribute("aria-label",
      `Sparkline of ${a.length} points, ${dir}: ${state.format(first)} to ${state.format(last)}, min ${state.format(Math.min(...a))}, max ${state.format(Math.max(...a))}.`);
  };

  // draw-in: sweep the line via a clip from left to right
  let stop = null;
  const drawIn = () => {
    stop && stop();
    draw(state.data);
    let len = 0;
    try { len = line.getTotalLength(); } catch { len = 0; }
    if (!len) return;
    line.style.strokeDasharray = `${len}`;
    if (state.fill) area.style.opacity = "0";
    dot.style.opacity = "0";
    stop = tween(620, (t) => {
      line.style.strokeDashoffset = `${len * (1 - t)}`;
      if (state.fill) area.style.opacity = `${t}`;
      dot.style.opacity = `${t}`;
    }, () => { line.style.strokeDasharray = "none"; });
  };

  draw(state.data);
  aria();
  requestAnimationFrame(drawIn);

  root.update = (next = []) => {
    const from = state.data;
    const to = cleanNums(Array.isArray(next) ? next : (next && next.data) || []);
    state.data = to;
    aria();
    stop && stop();
    // ensure line is solid (clear any draw-in dash) before tweening
    line.style.strokeDasharray = "none";
    if (state.fill) area.style.opacity = "1";
    stop = tween(420, (t) => draw(lerpArr(from, to, t)), () => draw(to));
    return root;
  };
  root.destroy = () => stop && stop();
  return root;
}
