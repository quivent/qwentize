// viz/index.js — agent 4. The Aurum data-art primitives (frozen surface, §6).
//
// Vanilla, no deps, offline. SVG-first, HiDPI-crisp (vectors scale perfectly),
// tabular numerals, token-driven palette, accessible (role="img" + aria-label),
// graceful with empty/NaN data, animated draw-in gated by prefers-reduced-motion.
//
// Each factory returns an HTMLElement/SVGElement ready to append, with:
//   .update(newData[, opts])  — smoothly retargets to new data
//   .destroy()                — cancels any in-flight animation (optional teardown)
//
// Public API (DO NOT rename — frozen contract):
//   viz.gauge({value,min,max,label,unit,tone,format})
//   viz.sparkline(data, {tone,fill,height,width,format})
//   viz.stream(series, {height,width,labels,tones,baseline,format})
//   viz.flow({nodes,links,width,height,format})
//   viz.ring({segments:[{label,value,tone}],center,format,gap})
//   viz.bars(data, {height,width,tone,tones,labels,format})
//   viz.line(series, {height,width,tones,labels,smooth,fill,format})
//   viz.heatmap(grid, {rows,cols,xLabels,yLabels,xTitle,yTitle,tone,min,max,format})
//
// Styling lives in css/viz.css (all selectors scoped under .viz / .viz-*).

import { gauge } from "./gauge.js";
import { sparkline } from "./sparkline.js";
import { stream } from "./stream.js";
import { flow } from "./flow.js";
import { ring } from "./ring.js";
import { bars, line } from "./charts.js";
import { heatmap } from "./heatmap.js";

export const viz = {
  gauge,
  sparkline,
  stream,
  flow,
  ring,
  bars,
  line,
  heatmap,
};

export default viz;
