// store.js — reactive key/value app store with localStorage persistence.
// FROZEN public API (get/set/update/subscribe/subscribeAll). Agent 23 may
// HARDEN (more keys, migrations, robustness) but must not break these
// signatures or the persisted-key behavior. See DESIGN_SYSTEM.md §7.

const PERSIST = new Set([
  "endpoint", "endpoints", "model", "conversations", "activeConversationId",
  "pricing", "theme", "prefs", "treasury", "runs",
]);
const LS_PREFIX = "qwentize.ui.";

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch { return fallback; }
}

const defaults = {
  endpoint: { name: "local", base: "" },     // base "" = same-origin proxy
  endpoints: { local: "" },
  model: "",
  health: { status: "unknown", model: "" },
  conversations: [],
  activeConversationId: null,
  messages: [],
  session: { tokensIn: 0, tokensOut: 0, costUsd: 0, savedUsd: 0, tokPerSec: 0, requests: 0 },
  metrics: null,
  slots: null,
  treasury: null,
  runs: null,
  pricing: { inUsdPerMTok: 0.0, outUsdPerMTok: 0.0, gpuUsdPerHr: 2.5 },
  theme: "aurum",
  prefs: { reducedMotion: null },
};

class Store {
  constructor() {
    this._state = {};
    this._subs = new Map();   // key -> Set(fn)
    this._all = new Set();
    for (const [k, v] of Object.entries(defaults)) {
      this._state[k] = PERSIST.has(k) ? load(k, v) : v;
    }
  }
  get(key) { return this._state[key]; }
  set(key, value) {
    this._state[key] = value;
    if (PERSIST.has(key)) { try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(value)); } catch {} }
    const subs = this._subs.get(key);
    if (subs) for (const fn of subs) { try { fn(value); } catch (e) { console.error("store sub", key, e); } }
    for (const fn of this._all) { try { fn(key, value); } catch (e) { console.error(e); } }
  }
  update(key, fn) { this.set(key, fn(this._state[key])); }
  subscribe(key, fn) {
    if (!this._subs.has(key)) this._subs.set(key, new Set());
    this._subs.get(key).add(fn);
    try { fn(this._state[key]); } catch (e) { console.error(e); }   // fire once now
    return () => this._subs.get(key)?.delete(fn);
  }
  subscribeAll(fn) { this._all.add(fn); return () => this._all.delete(fn); }
}

export const store = new Store();
