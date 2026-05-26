// viz/index.js — PLACEHOLDER (agent 4). Frozen public surface below.
// Each returns an HTMLElement (or SVG) that callers append; .update(data) optional.
function box(label) { const d = document.createElement("div"); d.className = "viz-stub"; d.setAttribute("aria-hidden", "true"); d.dataset.viz = label; return d; }
export const viz = {
  gauge(opts = {}) { const e = box("gauge"); e.update = () => {}; return e; },
  sparkline(data = [], opts = {}) { const e = box("sparkline"); e.update = () => {}; return e; },
  stream(data = [], opts = {}) { const e = box("stream"); e.update = () => {}; return e; },
  flow(opts = {}) { const e = box("flow"); e.update = () => {}; return e; },
  ring(opts = {}) { const e = box("ring"); e.update = () => {}; return e; },
};
