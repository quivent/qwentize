// services.js — cross-cutting polling + session accounting (agent 23).
// =============================================================================
// CONTRACT (read before editing — other agents depend on these guarantees)
// =============================================================================
// `startServices(ctx)` is called exactly once at boot (by main.js) and returns a
// teardown function. It is the SINGLE OWNER/WRITER of `store.session` and the
// only thing that polls the model endpoint in the background.
//
// What it writes (other views READ these; only this module writes them):
//   store.health   {status, model}            — liveness, polled ~every 4s
//   store.model    <id>                        — set once per endpoint if empty
//   store.metrics  {key:number} | null         — parsed /metrics, polled ~2s (null on 404)
//   store.slots    [...] | null                — /slots, polled ~2s (null on 404)
//   store.session  {tokensIn,tokensOut,costUsd,savedUsd,tokPerSec,requests}
//
// Lifecycle:
//   - On start AND whenever `store.endpoint` changes, the whole polling rig is
//     torn down and re-initialised against the new endpoint (fresh model probe,
//     fresh metrics baseline for tok/s deltas).
//   - All polling PAUSES while `document.hidden` (tab backgrounded) and RESUMES
//     on focus — we never burn the model server when nobody is looking.
//   - A single self-rescheduling timer scheme drives everything; teardown clears
//     it, removes listeners, and unsubscribes. Calling the returned fn is safe
//     and idempotent.
//
// tok/s derivation (store.session.tokPerSec):
//   Primary source is the `qz:usage` event (measured wall-clock rate from the
//   chat view). Between turns we fall back to a server-derived rate:
//     1) `llamacpp:predicted_tokens_seconds` straight from /metrics if present, else
//     2) the delta of `llamacpp:tokens_predicted_total` divided by the elapsed
//        wall time between two metrics polls (only when it actually advanced).
//
// SESSION-USAGE CONTRACT — the `qz:usage` event:
//   The chat view dispatches a window CustomEvent 'qz:usage' when an assistant
//   turn finishes:  detail = { usage, tokPerSec, model }.
//   `usage` is the OpenAI usage object {prompt_tokens, completion_tokens,
//   total_tokens} or null (if the server didn't return usage; an estimate may be
//   supplied via detail.estimate { promptTokens, completionTokens }).
//   On each event we update store.session IMMUTABLY:
//     tokensIn  += prompt_tokens
//     tokensOut += completion_tokens
//     requests  += 1
//     costUsd   += prompt_tokens/1e6 * pricing.inUsdPerMTok
//                + completion_tokens/1e6 * pricing.outUsdPerMTok
//     savedUsd  += MTP-yield heuristic (see below)
//     tokPerSec  = detail.tokPerSec  (when a positive number is present)
//
// savedUsd HEURISTIC — *** DEMO / NOTIONAL, not a billed figure ***
//   qwentize runs Multi-Token-Prediction / speculative decoding. The pitch is
//   "a faster decoder is a higher yield": accepted draft tokens shrink wall-time,
//   and GPU time is money. We translate that into a notional dollar amount so the
//   Mint/Economy views have something honest-ish to show.
//
//   Assume speculative decoding saved ~MTP_SPEEDUP of the wall-time that the same
//   completion would otherwise have cost on plain autoregressive decoding. If a
//   turn produced `outTok` tokens at an *observed* effective rate `rate` tok/s,
//   then:
//       observedWallSec = outTok / rate
//       baselineWallSec  = observedWallSec / (1 - MTP_SPEEDUP)   // would-be slower
//       savedSec         = baselineWallSec - observedWallSec
//       savedUsd        += savedSec/3600 * pricing.gpuUsdPerHr
//   This is a back-of-envelope marketing number, clearly labelled DEMO in the UI.
//   It is NOT measured acceptance and should never be presented as billing truth.
// =============================================================================

const HEALTH_MS = 4000;   // /health cadence
const POLL_MS = 2000;     // /metrics + /slots cadence
const MTP_SPEEDUP = 0.35; // DEMO: assumed fraction of wall-time saved by spec-decode

// Metric keys (llama-server Prometheus exposition; labels are stripped by api.metrics()).
const M_PREDICTED_TOTAL = "llamacpp:tokens_predicted_total";
const M_PREDICTED_RATE = "llamacpp:predicted_tokens_seconds";

export function startServices(ctx) {
  const { store, api } = ctx;

  // ---- per-endpoint mutable rig state (replaced on every re-init) ----------
  let rig = null;          // { timers:Set, gen, lastPred, lastPredAt, modelDone }
  let endpointUnsub = null;
  let usageHandler = null;
  let visHandler = null;
  let torn = false;
  let lastEndpointKey = null;

  // A monotonically-increasing generation id guards against late async results
  // (a fetch resolving after the endpoint changed must be discarded).
  let generation = 0;

  // -------------------------------------------------------------------------
  // small timer manager: a self-rescheduling loop that respects document.hidden
  // -------------------------------------------------------------------------
  function makeRig() {
    const r = {
      gen: ++generation,
      timers: new Set(),
      lastPred: null,        // last seen tokens_predicted_total
      lastPredAt: 0,         // timestamp (ms) of that reading
      modelDone: false,      // models() probe completed for this endpoint
    };
    return r;
  }

  function isStale(r) { return torn || !rig || rig !== r || r.gen !== generation; }

  // schedule `fn` to run after `ms`, but only while visible; if hidden, the loop
  // is paused and re-armed by the visibility handler. Returns nothing; the loop
  // re-arms itself by calling `loop()` again.
  function every(r, ms, tick) {
    const loop = () => {
      if (isStale(r)) return;
      const id = setTimeout(async () => {
        r.timers.delete(id);
        if (isStale(r)) return;
        if (typeof document !== "undefined" && document.hidden) {
          // paused — the visibilitychange handler will resume by re-arming.
          return;
        }
        try { await tick(r); } catch { /* tolerate transient failures */ }
        if (!isStale(r)) loop();
      }, ms);
      r.timers.add(id);
    };
    loop();
  }

  function clearRig(r) {
    if (!r) return;
    for (const id of r.timers) clearTimeout(id);
    r.timers.clear();
  }

  // -------------------------------------------------------------------------
  // pollers
  // -------------------------------------------------------------------------
  async function pollHealth(r) {
    // api.health() never throws (it maps failures to {status:'down'}).
    const h = await api.health();
    if (isStale(r)) return;
    store.set("health", h);
  }

  async function pollModel(r) {
    if (r.modelDone) return;
    let list = null;
    try { list = await api.models(); } catch { list = null; }
    if (isStale(r)) return;
    r.modelDone = true; // only attempt once per endpoint regardless of outcome
    if (Array.isArray(list) && list[0] && list[0].id) {
      if (!store.get("model")) store.set("model", list[0].id);
    }
  }

  async function pollMetrics(r) {
    let map = null;
    try {
      map = await api.metrics();
    } catch (e) {
      // 404 on older servers → store null, do not spam the console.
      if (e && e.status === 404) map = null;
      else map = null;
    }
    if (isStale(r)) return;
    store.set("metrics", map);
    deriveServerRate(r, map);
  }

  async function pollSlots(r) {
    let slots = null;
    try {
      slots = await api.slots();
    } catch (e) {
      if (e && e.status === 404) slots = null;
      else slots = null;
    }
    if (isStale(r)) return;
    store.set("slots", slots);
  }

  // Derive a tok/s figure from server metrics and write it into session.
  // The chat view's measured rate (via qz:usage) takes precedence; this only
  // fills the gap between turns so the HUD shows something live.
  function deriveServerRate(r, map) {
    if (!map) { r.lastPred = null; return; }
    const now = Date.now();

    let rate = null;
    if (Number.isFinite(map[M_PREDICTED_RATE]) && map[M_PREDICTED_RATE] > 0) {
      rate = map[M_PREDICTED_RATE];
    }

    // Delta-based fallback off the cumulative predicted-token counter.
    const total = map[M_PREDICTED_TOTAL];
    if (Number.isFinite(total)) {
      if (r.lastPred != null && r.lastPredAt > 0) {
        const dTok = total - r.lastPred;
        const dt = (now - r.lastPredAt) / 1000;
        if (dTok > 0 && dt > 0) {
          const deltaRate = dTok / dt;
          // prefer the delta rate when the instantaneous gauge is absent
          if (rate == null) rate = deltaRate;
        }
      }
      r.lastPred = total;
      r.lastPredAt = now;
    }

    if (rate != null && rate > 0) {
      const cur = store.get("session") || {};
      // Only overwrite if it actually changed meaningfully (avoid churn).
      if (Math.abs((cur.tokPerSec || 0) - rate) > 0.05) {
        store.set("session", { ...cur, tokPerSec: round1(rate) });
      }
    }
  }

  // -------------------------------------------------------------------------
  // qz:usage — session cost accounting (this module is the sole writer)
  // -------------------------------------------------------------------------
  function onUsage(ev) {
    const detail = (ev && ev.detail) || {};
    const usage = detail.usage || null;
    const est = detail.estimate || null;

    let promptTok = 0, compTok = 0;
    if (usage) {
      promptTok = num(usage.prompt_tokens);
      compTok = num(usage.completion_tokens);
      // some servers only send total_tokens; back out completion if needed
      if (!compTok && num(usage.total_tokens) && promptTok) {
        compTok = Math.max(0, num(usage.total_tokens) - promptTok);
      }
    } else if (est) {
      promptTok = num(est.promptTokens);
      compTok = num(est.completionTokens);
    }

    const pricing = store.get("pricing") || {};
    const inRate = num(pricing.inUsdPerMTok);
    const outRate = num(pricing.outUsdPerMTok);
    const gpuRate = num(pricing.gpuUsdPerHr);

    const cost = (promptTok / 1e6) * inRate + (compTok / 1e6) * outRate;

    // observed effective rate for this turn (prefer the event's measured value,
    // else whatever tok/s the HUD currently shows).
    const cur = store.get("session") || {};
    const evRate = num(detail.tokPerSec);
    const rate = evRate > 0 ? evRate : num(cur.tokPerSec);

    // --- DEMO MTP-yield: see header for the full heuristic derivation ---
    let saved = 0;
    if (compTok > 0 && rate > 0 && gpuRate > 0 && MTP_SPEEDUP > 0 && MTP_SPEEDUP < 1) {
      const observedWallSec = compTok / rate;
      const baselineWallSec = observedWallSec / (1 - MTP_SPEEDUP);
      const savedSec = baselineWallSec - observedWallSec;
      saved = (savedSec / 3600) * gpuRate;
    }

    const next = {
      ...cur,
      tokensIn: num(cur.tokensIn) + promptTok,
      tokensOut: num(cur.tokensOut) + compTok,
      requests: num(cur.requests) + 1,
      costUsd: num(cur.costUsd) + cost,
      savedUsd: num(cur.savedUsd) + saved,
      tokPerSec: evRate > 0 ? round1(evRate) : (num(cur.tokPerSec) || 0),
    };
    store.set("session", next);
  }

  // -------------------------------------------------------------------------
  // (re)initialisation against the current endpoint
  // -------------------------------------------------------------------------
  function reinit() {
    if (torn) return;
    clearRig(rig);
    rig = makeRig();
    const r = rig;

    // kick each poller immediately, then on its cadence.
    pollHealth(r).catch(() => {});
    pollModel(r).catch(() => {});
    pollMetrics(r).catch(() => {});
    pollSlots(r).catch(() => {});

    every(r, HEALTH_MS, pollHealth);
    every(r, POLL_MS, async (rr) => { await pollMetrics(rr); await pollSlots(rr); });
    // model probe retries on the health cadence until it succeeds once.
    every(r, HEALTH_MS, pollModel);
  }

  // -------------------------------------------------------------------------
  // wiring
  // -------------------------------------------------------------------------
  if (typeof window !== "undefined") {
    usageHandler = (ev) => { try { onUsage(ev); } catch (e) { console.error("qz:usage", e); } };
    window.addEventListener("qz:usage", usageHandler);
  }

  if (typeof document !== "undefined") {
    visHandler = () => {
      if (torn || !document.hidden) {
        // became visible (or already visible): re-arm the loops so they resume
        // promptly rather than waiting out a paused cycle.
        if (!torn && rig) {
          const r = rig;
          // clear any pending (paused) timers and restart the cadences.
          clearRig(r);
          pollHealth(r).catch(() => {});
          pollMetrics(r).catch(() => {});
          pollSlots(r).catch(() => {});
          every(r, HEALTH_MS, pollHealth);
          every(r, POLL_MS, async (rr) => { await pollMetrics(rr); await pollSlots(rr); });
          every(r, HEALTH_MS, pollModel);
        }
      }
      // when hidden, the per-timer guard skips ticks; nothing to do here.
    };
    document.addEventListener("visibilitychange", visHandler);
  }

  // re-init whenever the endpoint object changes (subscribe fires once now too).
  endpointUnsub = store.subscribe("endpoint", (ep) => {
    const key = ep ? (ep.name + "|" + (ep.base || "")) : "";
    if (key === lastEndpointKey) return; // ignore no-op notifications
    lastEndpointKey = key;
    reinit();
  });

  // -------------------------------------------------------------------------
  // teardown
  // -------------------------------------------------------------------------
  return function stopServices() {
    if (torn) return;
    torn = true;
    generation++;            // invalidate any in-flight async results
    clearRig(rig);
    rig = null;
    if (endpointUnsub) { try { endpointUnsub(); } catch {} endpointUnsub = null; }
    if (usageHandler && typeof window !== "undefined") {
      window.removeEventListener("qz:usage", usageHandler); usageHandler = null;
    }
    if (visHandler && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", visHandler); visHandler = null;
    }
  };
}

// --- tiny numeric helpers -----------------------------------------------------
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function round1(v) { return Math.round(v * 10) / 10; }
