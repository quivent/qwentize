// api.js — endpoint client. All requests are SAME-ORIGIN; the Go proxy
// (qwentize ui) forwards them to the configured model server, so there is no
// CORS and no secret in the browser. FROZEN signatures (DESIGN_SYSTEM.md §8).
// Agent 23 may harden (retries, reconnection, richer error mapping) without
// changing these signatures.

export class ApiError extends Error {
  constructor(status, message) { super(message || ("HTTP " + status)); this.name = "ApiError"; this.status = status; }
}

// base() returns "" (same-origin) unless a store endpoint base is set to an
// absolute URL (advanced). Kept indirection so agent 23 can route per-endpoint.
let _baseResolver = () => "";
export function setBaseResolver(fn) { _baseResolver = fn; }
function url(path) { const b = _baseResolver() || ""; return b.replace(/\/$/, "") + path; }

async function jsonFetch(path, opts = {}) {
  let resp;
  try { resp = await fetch(url(path), opts); }
  catch (e) { throw new ApiError(0, "cannot reach server — is `qwentize serve` running?"); }
  if (!resp.ok) {
    let msg = "HTTP " + resp.status;
    try { const j = await resp.json(); msg = j?.error?.message || j?.message || msg; } catch {}
    throw new ApiError(resp.status, msg);
  }
  return resp;
}

// --- SSE helper: POST a body, stream `data:` lines, call onLine(obj) ---
async function postSSE(path, body, onLine, signal) {
  const resp = await fetch(url(path), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  }).catch((e) => { if (e.name === "AbortError") throw e; throw new ApiError(0, "cannot reach server — is `qwentize serve` running?"); });
  if (!resp.ok) {
    let msg = "HTTP " + resp.status;
    try { const j = await resp.json(); msg = j?.error?.message || j?.message || msg; } catch {}
    throw new ApiError(resp.status, msg);
  }
  const reader = resp.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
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
      try { onLine(JSON.parse(payload)); } catch {}
    }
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

  async models() { const r = await jsonFetch("/v1/models"); const j = await r.json(); return j.data || []; },
  async health() { try { const r = await jsonFetch("/health"); const j = await r.json(); return { status: j.status || "ok", model: j.model || "" }; } catch (e) { return { status: "down", model: "", error: e.message }; } },
  async props() { const r = await jsonFetch("/props"); return r.json(); },
  async slots() { const r = await jsonFetch("/slots"); return r.json(); },

  // Prometheus text -> { metric_name: number } (last value wins; labels ignored)
  async metrics() {
    const r = await jsonFetch("/metrics");
    const txt = await r.text();
    const out = {};
    for (const line of txt.split("\n")) {
      if (!line || line.startsWith("#")) continue;
      const m = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{[^}]*\})?\s+([-\d.eE+]+)/);
      if (m) out[m[1]] = parseFloat(m[2]);
    }
    return out;
  },
};
