// store.js — reactive key/value app store with localStorage persistence.
// FROZEN public API (get/set/update/subscribe/subscribeAll). Agent 23 may
// HARDEN (more keys, migrations, robustness) but must not break these
// signatures or the persisted-key behavior. See DESIGN_SYSTEM.md §7.

const PERSIST = new Set([
  "endpoint", "endpoints", "model", "conversations", "activeConversationId",
  "pricing", "theme", "prefs", "treasury", "runs",
]);
const LS_PREFIX = "qwentize.ui.";
const SCHEMA_KEY = LS_PREFIX + "__schema";
const SCHEMA_VERSION = 1;

// Safe localStorage access — private/incognito modes and SSR can throw on mere
// access. ls() returns the Storage or null; all callers tolerate null.
function ls() {
  try { return typeof localStorage !== "undefined" ? localStorage : null; }
  catch { return null; }
}

function load(key, fallback) {
  const s = ls();
  if (!s) return fallback;
  try {
    const raw = s.getItem(LS_PREFIX + key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch { return fallback; }
}

// Persist one key, guarding quota / serialization / disabled-storage errors.
// On QuotaExceededError we degrade silently (the in-memory state still wins);
// the value simply won't survive a reload. Never throws.
function persist(key, value) {
  const s = ls();
  if (!s) return;
  let raw;
  try { raw = JSON.stringify(value); }
  catch (e) { console.warn("store: cannot serialize", key, e); return; }
  try { s.setItem(LS_PREFIX + key, raw); }
  catch (e) {
    const quota = e && (e.name === "QuotaExceededError" || e.code === 22 || e.code === 1014);
    if (quota) console.warn("store: localStorage quota exceeded — '" + key + "' not persisted");
    // any other failure (storage disabled, etc.) is swallowed: state stays in memory
  }
}

// No-op migration hook. When the persisted schema changes, add transforms here
// keyed by version; today there is nothing to migrate. Safe on every boot.
function migrate() {
  const s = ls();
  if (!s) return;
  let from = 0;
  try { from = parseInt(s.getItem(SCHEMA_KEY) || "0", 10) || 0; } catch { from = 0; }
  if (from === SCHEMA_VERSION) return;
  // --- future migrations go here, e.g.: if (from < 2) { ...rewrite keys... } ---
  // (none yet — this is intentionally a no-op until the schema actually changes)
  try { s.setItem(SCHEMA_KEY, String(SCHEMA_VERSION)); } catch { /* ignore */ }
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
    migrate();                // run any persisted-schema migrations (no-op today)
    for (const [k, v] of Object.entries(defaults)) {
      this._state[k] = PERSIST.has(k) ? load(k, v) : v;
    }
  }
  get(key) { return this._state[key]; }
  set(key, value) {
    this._state[key] = value;
    if (PERSIST.has(key)) persist(key, value);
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
