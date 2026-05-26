// format.js — number / money / token / byte / duration formatters. FROZEN.
// Exposed to views as ctx.fmt. Money uses tabular figures at the CSS layer.

const usdFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const usdFmtPrecise = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 6 });
const numFmt = new Intl.NumberFormat("en-US");

function compact(n, digits = 1) {
  if (n == null || isNaN(n)) return "—";
  const abs = Math.abs(n);
  const units = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]];
  for (const [v, s] of units) if (abs >= v) return (n / v).toFixed(digits).replace(/\.0$/, "") + s;
  return String(Math.round(n));
}

export const fmt = {
  usd(n) { if (n == null || isNaN(n)) return "—"; return Math.abs(n) < 1 && n !== 0 ? usdFmtPrecise.format(n) : usdFmt.format(n); },
  usdCompact(n) { if (n == null || isNaN(n)) return "—"; return "$" + compact(n); },
  num(n) { return n == null || isNaN(n) ? "—" : numFmt.format(n); },
  numCompact(n) { return compact(n); },
  tokens(n) { return n == null || isNaN(n) ? "—" : compact(n) + " tok"; },
  pct(n, digits = 1) { return n == null || isNaN(n) ? "—" : (n * 100).toFixed(digits) + "%"; },
  signedPct(n, digits = 1) { if (n == null || isNaN(n)) return "—"; const s = (n * 100).toFixed(digits); return (n >= 0 ? "+" : "") + s + "%"; },
  bytes(n) {
    if (n == null || isNaN(n)) return "—";
    const u = ["B", "KB", "MB", "GB", "TB"]; let i = 0; let v = n;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return v.toFixed(v < 10 && i > 0 ? 1 : 0) + " " + u[i];
  },
  duration(ms) {
    if (ms == null || isNaN(ms)) return "—";
    const s = ms / 1000;
    if (s < 1) return Math.round(ms) + "ms";
    if (s < 60) return s.toFixed(1) + "s";
    const m = Math.floor(s / 60); const r = Math.round(s % 60);
    if (m < 60) return m + "m " + r + "s";
    const h = Math.floor(m / 60); return h + "h " + (m % 60) + "m";
  },
  rate(n, digits = 1) { return n == null || isNaN(n) ? "—" : n.toFixed(digits) + " tok/s"; },
  // tone(n) -> 'jade' | 'loss' | 'muted' for coloring deltas
  tone(n) { return n > 0 ? "jade" : n < 0 ? "loss" : "muted"; },
};
