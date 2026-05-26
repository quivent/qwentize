// api.js — endpoint client. All requests are SAME-ORIGIN; the Go proxy
// (qwentize ui) forwards them to the configured model server, so there is no
// CORS and no secret in the browser. FROZEN signatures (DESIGN_SYSTEM.md §8).
// Agent 23 may harden (retries, reconnection, richer error mapping) without
// changing these signatures.

export class ApiError extends Error {
  constructor(status, message) { super(message || ("HTTP " + status)); this.name = "ApiError"; this.status = status; }
}

// AbortError (caller called controller.abort()) is NOT a server error: it must
// reject cleanly and stay distinguishable from a real failure. Callers can test
// `err.name === "AbortError"` (or use this helper) to swallow it silently.
export function isAbort(e) {
  return !!e && (e.name === "AbortError" || (typeof DOMException !== "undefined" && e instanceof DOMException && e.name === "AbortError"));
}

// base() returns "" (same-origin) unless a store endpoint base is set to an
// absolute URL (advanced). Kept indirection so agent 23 can route per-endpoint.
let _baseResolver = () => "";
export function setBaseResolver(fn) { _baseResolver = fn; }
function url(path) { const b = _baseResolver() || ""; return b.replace(/\/$/, "") + path; }

const UNREACHABLE = "cannot reach server — is `qwentize serve` running?";

// Normalize a raw fetch rejection: pass AbortError straight through (callers
// expect to recognize it); everything else becomes an ApiError(0, ...) with a
// stable, human message.
function networkError(e) {
  if (isAbort(e)) return e;                 // never wrap aborts as ApiError(0)
  if (e instanceof ApiError) return e;
  return new ApiError(0, UNREACHABLE);
}

// Build the best error message we can from a non-ok response, draining the body.
async function responseError(resp) {
  let msg = "HTTP " + resp.status + (resp.statusText ? " " + resp.statusText : "");
  try {
    const ct = resp.headers && resp.headers.get && resp.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      const j = await resp.json();
      msg = j?.error?.message || j?.message || j?.error || msg;
    } else {
      const t = (await resp.text()).trim();
      if (t) msg = t.slice(0, 300);
    }
  } catch { /* body unreadable — keep the status line */ }
  return new ApiError(resp.status, msg);
}

async function jsonFetch(path, opts = {}) {
  let resp;
  try { resp = await fetch(url(path), opts); }
  catch (e) { throw networkError(e); }
  if (!resp.ok) throw await responseError(resp);
  return resp;
}

// Retry wrapper for IDEMPOTENT GETs only (health/models/metrics/slots/props).
// Retries transient failures — network errors and 5xx — up to `max` times with
// exponential backoff. Never retries: aborts, 4xx (client errors, incl. 404),
// or requests carrying a signal already aborted. POSTs are never retried.
async function getWithRetry(path, opts = {}, max = 2) {
  let attempt = 0;
  for (;;) {
    try {
      return await jsonFetch(path, opts);
    } catch (e) {
      if (isAbort(e)) throw e;                          // honor cancellation
      const status = e instanceof ApiError ? e.status : 0;
      const transient = status === 0 || status >= 500;  // network or server-side
      if (!transient || attempt >= max) throw e;
      if (opts.signal && opts.signal.aborted) throw e;
      const delay = 150 * Math.pow(2, attempt);         // 150ms, 300ms
      attempt++;
      await sleep(delay, opts.signal);
    }
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(abortError()); return; }
    const id = setTimeout(() => { cleanup(); resolve(); }, ms);
    function cleanup() { clearTimeout(id); if (signal) signal.removeEventListener("abort", onAbort); }
    function onAbort() { cleanup(); reject(abortError()); }
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

function abortError() {
  try { return new DOMException("Aborted", "AbortError"); }
  catch { const e = new Error("Aborted"); e.name = "AbortError"; return e; }
}

// --- SSE helper: POST a body, stream `data:` lines, call onLine(obj) ---
async function postSSE(path, body, onLine, signal) {
  const resp = await fetch(url(path), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  }).catch((e) => { throw networkError(e); });   // AbortError passes through cleanly
  if (!resp.ok) throw await responseError(resp);
  if (!resp.body) throw new ApiError(0, "server returned no streaming body");
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") return;
        try { onLine(JSON.parse(payload)); } catch { /* skip malformed frame */ }
      }
    }
  } catch (e) {
    throw networkError(e);   // abort during read rejects cleanly as AbortError
  }
}

export const api = {
  async chatStream({ messages, model, temperature = 0.7, max_tokens, signal } = {}, onDelta = () => {}) {
    let text = "", usage = null;
    const body = { messages, stream_options: { include_usage: true } };
    if (model) body.model = model;
    if (temperature != null) body.temperature = temperature;
    if (max_tokens) body.max_tokens = max_tokens;
    await postSSE("/v1/chat/completions", body, (c) => {
      const d = c?.choices?.[0]?.delta?.content;
      if (d) { text += d; onDelta(d); }
      if (c?.usage) usage = c.usage;
    }, signal);
    return { text, usage };
  },

  async chat({ messages, model, temperature = 0.7, max_tokens, signal } = {}) {
    const body = { messages, stream: false, temperature };
    if (model) body.model = model;
    if (max_tokens) body.max_tokens = max_tokens;
    const resp = await jsonFetch("/v1/chat/completions", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
    });
    const j = await resp.json();
    if (j.error) throw new ApiError(0, j.error.message);
    return { text: j.choices?.[0]?.message?.content || "", usage: j.usage || null };
  },

  async complete({ prompt, n_predict = 256, temperature = 0.7, signal } = {}, onDelta = () => {}) {
    let text = "", tokPerSec = 0;
    await postSSE("/completion", { prompt, n_predict, temperature }, (c) => {
      if (c.content) { text += c.content; onDelta(c.content); }
      if (c.stop && c.timings?.predicted_per_second) tokPerSec = c.timings.predicted_per_second;
    }, signal);
    return { text, tokPerSec };
  },

  async models() { const r = await getWithRetry("/v1/models"); const j = await r.json(); return Array.isArray(j?.data) ? j.data : []; },
  async health() {
    try { const r = await getWithRetry("/health"); const j = await r.json(); return { status: j.status || "ok", model: j.model || "" }; }
    catch (e) { if (isAbort(e)) throw e; return { status: "down", model: "", error: e.message }; }
  },
  async props() { const r = await getWithRetry("/props"); return r.json(); },
  async slots() { const r = await getWithRetry("/slots"); return r.json(); },

  // Prometheus text -> { metric_name: number } (last value wins; labels ignored).
  // Tolerant: skips comments/blank lines, ignores +Inf/-Inf/NaN, accepts label
  // blocks containing escaped quotes/braces, and silently drops unparsable rows.
  async metrics() {
    const r = await getWithRetry("/metrics");
    const txt = await r.text();
    const out = {};
    for (let line of txt.split("\n")) {
      line = line.trim();
      if (!line || line[0] === "#") continue;
      const m = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{.*\})?\s+([-+]?[\d.]+(?:[eE][-+]?\d+)?|[-+]?Inf|NaN)\b/);
      if (!m) continue;
      const v = parseFloat(m[2]);   // Inf/NaN -> NaN here; callers ignore non-finite
      if (Number.isFinite(v)) out[m[1]] = v;
    }
    return out;
  },
};
