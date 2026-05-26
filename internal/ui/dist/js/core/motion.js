// motion.js — Aurum micro-interaction system (agent 5).
//
// A small, tasteful, spring-based motion language for the qwentize UI. The
// feeling is calm and expensive: gold settles into place, value is *earned*,
// nothing bounces like a toy. Built on the Web Animations API + CSS only; no
// dependencies, no build, offline-clean.
//
// FROZEN public surface (other modules already call these — do NOT rename):
//   prefersMotion()                  -> boolean, live (matchMedia change tracked)
//   spring(el, keyframes, opts)      -> Animation | null
//   shimmer(el)                      -> stop fn
//   enter(el)                        -> Animation | null
//   countUp(el, to, fmt=String)      -> void
// Extensions (this module owns):
//   stagger(els, perFn, {delay})     -> Animation[] (each child's animation)
//   rise(el)                         -> Animation | null
//   pulse(el, tone)                  -> Animation | null  (tone: gold|jade|loss|cyan)
//   flyToken(fromRect, toRect, opts) -> Promise<void> (a gold mote flies A→B)
//   transition(el, fn)               -> void (FLIP: animate layout change in fn)
//
// Contract (DESIGN_SYSTEM.md §3): every animation is gated behind
// prefers-reduced-motion. When motion is off, ALL animators become instant
// no-ops that still set the final state (the UI must be beautiful at rest).

// ── Live reduced-motion signal ──────────────────────────────────────────────
// Kept current by listening to the matchMedia change event so toggling the OS
// setting updates behaviour without a reload.
const reduce = matchMedia("(prefers-reduced-motion: reduce)");
let motionOn = !reduce.matches;
const onReduceChange = (e) => { motionOn = !e.matches; };
// addEventListener is the modern API; addListener is the legacy fallback.
if (typeof reduce.addEventListener === "function") reduce.addEventListener("change", onReduceChange);
else if (typeof reduce.addListener === "function") reduce.addListener(onReduceChange);

// ── Easing tokens (mirror tokens.css §3) ────────────────────────────────────
// Spring easing is intentionally gentle — a soft, premium settle, never a
// cartoon overshoot. We expose two springs: the standard settle and a softer
// one for larger / slower moves.
const EASE_OUT = "cubic-bezier(0.22, 0.61, 0.36, 1)";
const EASE_SPRING = "cubic-bezier(0.34, 1.56, 0.64, 1)";
const EASE_SETTLE = "cubic-bezier(0.16, 1.04, 0.36, 1)"; // gentler than spring, near-no overshoot
const DUR_FAST = 140;
const DUR = 240;
const DUR_SLOW = 480;

// Per-element bookkeeping so we can cancel in-flight work (count-ups, shimmers).
const counts = new WeakMap();   // el -> rAF id of an active countUp
const shimmers = new WeakMap(); // el -> stop fn of an active shimmer

const TONE_GLOW = {
  gold: "0 0 24px rgba(217, 180, 90, 0.45)",
  jade: "0 0 20px rgba(74, 222, 128, 0.40)",
  cyan: "0 0 20px rgba(65, 224, 208, 0.36)",
  loss: "0 0 20px rgba(255, 92, 92, 0.40)",
};

// reduce-precision read of a number already rendered into an element, so
// countUp can resume from whatever is on screen.
function readNumber(el) {
  const raw = (el && (el.dataset && el.dataset.value != null ? el.dataset.value : el.textContent)) || "";
  // strip anything that isn't a digit, sign, decimal point or exponent sign
  const cleaned = String(raw).replace(/[^0-9.+\-eE]/g, "");
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : 0;
}

// Safe WAAPI helper — returns null if the platform can't animate this element.
function animate(el, keyframes, opts) {
  if (!el || typeof el.animate !== "function") return null;
  try { return el.animate(keyframes, opts); } catch { return null; }
}

export const motion = {
  // ── Frozen surface ─────────────────────────────────────────────────────
  prefersMotion() { return motionOn; },

  // spring: the workhorse. Premium settle easing, fills both ends so the final
  // frame sticks. Honors reduced-motion by snapping to the last keyframe.
  spring(el, keyframes, opts = {}) {
    if (!el) return null;
    if (!motionOn) {
      // Instant: apply the final keyframe's style and skip the animation.
      const last = Array.isArray(keyframes) ? keyframes[keyframes.length - 1] : keyframes;
      if (last && typeof last === "object") {
        for (const [k, v] of Object.entries(last)) {
          if (k === "offset" || k === "easing" || k === "composite") continue;
          try { el.style[k] = v === "none" ? "" : v; } catch { /* ignore */ }
        }
      }
      return null;
    }
    return animate(el, keyframes, {
      duration: DUR,
      easing: EASE_SPRING,
      fill: "both",
      ...opts,
    });
  },

  // enter: the canonical "appear" — a quiet lift + fade-in. Used for mounting
  // cards, messages, panels.
  enter(el) {
    if (!el) return null;
    if (!motionOn) { el.style.opacity = ""; el.style.transform = ""; return null; }
    return animate(el, [
      { opacity: 0, transform: "translateY(8px)" },
      { opacity: 1, transform: "translateY(0)" },
    ], { duration: DUR, easing: EASE_SETTLE, fill: "both" });
  },

  // rise: a longer, more deliberate ascent — gold ascends. Slightly larger
  // travel + scale, for hero values / treasure reveals.
  rise(el) {
    if (!el) return null;
    if (!motionOn) { el.style.opacity = ""; el.style.transform = ""; return null; }
    return animate(el, [
      { opacity: 0, transform: "translateY(16px) scale(0.985)" },
      { opacity: 1, transform: "translateY(0) scale(1)" },
    ], { duration: DUR_SLOW, easing: EASE_SETTLE, fill: "both" });
  },

  // stagger: run perFn(el, i) across els, each offset by `delay` ms. perFn
  // should return an Animation (e.g. m.enter/m.rise) or null. With motion off
  // we still call perFn (which will instantly set final state) — no delays.
  stagger(els, perFn = (el) => motion.enter(el), { delay = 60 } = {}) {
    const list = Array.from(els || []);
    const out = [];
    list.forEach((el, i) => {
      const anim = perFn(el, i);
      if (anim && motionOn && delay > 0) {
        // Push each successive element a little later for a cascading reveal.
        try {
          const t = anim.effect && anim.effect.getTiming ? anim.effect.getTiming() : null;
          anim.effect.updateTiming({ delay: i * delay, duration: (t && t.duration) || DUR });
        } catch { /* updateTiming unsupported — leave as-is */ }
      }
      out.push(anim);
    });
    return out;
  },

  // pulse: a single soft glow/scale heartbeat to draw the eye to a value that
  // just changed. Tone tints the glow (gold value, jade profit, loss/cyan).
  pulse(el, tone = "gold") {
    if (!el) return null;
    if (!motionOn) return null; // pulse is pure emphasis; no resting state to set
    const glow = TONE_GLOW[tone] || TONE_GLOW.gold;
    return animate(el, [
      { boxShadow: "0 0 0 rgba(0,0,0,0)", transform: "scale(1)" },
      { boxShadow: glow, transform: "scale(1.025)", offset: 0.4 },
      { boxShadow: "0 0 0 rgba(0,0,0,0)", transform: "scale(1)" },
    ], { duration: DUR_SLOW, easing: EASE_OUT });
  },

  // shimmer: a slow molten-gold light-sweep across el. For emphasizing a
  // value / treasure. Adds .fx-shimmer (CSS drives the sweep). Returns a stop
  // fn. Cancels a previous shimmer on the same el. Reduced-motion: no-op
  // (returns a stop fn anyway so callers don't special-case).
  shimmer(el) {
    if (!el) return () => {};
    // Replace any in-flight shimmer on this element.
    const prev = shimmers.get(el);
    if (prev) prev();
    if (!motionOn) return () => {};
    el.classList.add("fx-shimmer");
    const stop = () => {
      el.classList.remove("fx-shimmer");
      if (shimmers.get(el) === stop) shimmers.delete(el);
    };
    shimmers.set(el, stop);
    return stop;
  },

  // countUp: animate the element's number from its current rendered value to
  // `to`, formatting each frame with fmt (tabular output expected from the
  // caller's CSS). Eased (ease-out), cancels any in-flight count on the same
  // el, and honors reduced-motion by setting the final number instantly.
  countUp(el, to, fmt = String) {
    if (!el) return;
    // Cancel a previous count on this element.
    const prev = counts.get(el);
    if (prev != null) { cancelAnimationFrame(prev); counts.delete(el); }

    const target = Number(to) || 0;
    if (!motionOn) { el.textContent = fmt(target); if (el.dataset) el.dataset.value = String(target); return; }

    const from = readNumber(el);
    if (from === target) { el.textContent = fmt(target); if (el.dataset) el.dataset.value = String(target); return; }

    // Duration scales gently with the magnitude of the change, clamped, so a
    // huge jump doesn't crawl and a tiny one doesn't feel instant.
    const span = Math.abs(target - from);
    const duration = Math.min(DUR_SLOW * 2, Math.max(DUR, 360 + Math.log10(1 + span) * 120));
    const start = performance.now();
    // easeOutCubic — fast then settles, matching the rest of the language.
    const ease = (t) => 1 - Math.pow(1 - t, 3);

    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const v = from + (target - from) * ease(t);
      el.textContent = fmt(t < 1 ? v : target);
      if (t < 1) {
        counts.set(el, requestAnimationFrame(tick));
      } else {
        if (el.dataset) el.dataset.value = String(target);
        counts.delete(el);
      }
    };
    counts.set(el, requestAnimationFrame(tick));
  },

  // flyToken: a small gold mote flies from one rect to another along a gentle
  // arc — used when a value is "earned" (e.g. a token accepted, profit booked).
  // fromRect / toRect are DOMRect-like {left,top,width,height}. Resolves when
  // the mote lands. Reduced-motion / missing rects: resolve immediately.
  // opts: { tone='gold', size=8, container=document.body, arc=true }
  flyToken(fromRect, toRect, opts = {}) {
    const { tone = "gold", size = 8, container = document.body, arc = true } = opts;
    if (!motionOn || !fromRect || !toRect || !container) return Promise.resolve();

    const cx = (r) => r.left + r.width / 2;
    const cy = (r) => r.top + r.height / 2;
    const x0 = cx(fromRect), y0 = cy(fromRect);
    const x1 = cx(toRect), y1 = cy(toRect);
    const dx = x1 - x0, dy = y1 - y0;

    const mote = document.createElement("span");
    mote.className = "fx-token fx-token--" + tone;
    mote.setAttribute("aria-hidden", "true");
    mote.style.position = "fixed";
    mote.style.left = "0";
    mote.style.top = "0";
    mote.style.width = size + "px";
    mote.style.height = size + "px";
    mote.style.transform = `translate(${x0 - size / 2}px, ${y0 - size / 2}px)`;
    mote.style.zIndex = "var(--z-toast)";
    mote.style.pointerEvents = "none";
    container.appendChild(mote);

    // A subtle upward bow on the path so it reads as "lifted", not slid.
    const lift = arc ? -Math.min(120, Math.max(24, Math.hypot(dx, dy) * 0.18)) : 0;
    const mx = x0 + dx * 0.5, my = y0 + dy * 0.5 + lift;

    const frames = [
      { transform: `translate(${x0 - size / 2}px, ${y0 - size / 2}px) scale(0.6)`, opacity: 0 },
      { transform: `translate(${mx - size / 2}px, ${my - size / 2}px) scale(1)`, opacity: 1, offset: 0.5 },
      { transform: `translate(${x1 - size / 2}px, ${y1 - size / 2}px) scale(0.7)`, opacity: 0 },
    ];
    const anim = animate(mote, frames, { duration: 620, easing: EASE_OUT, fill: "both" });

    return new Promise((resolve) => {
      const done = () => { mote.remove(); resolve(); };
      if (anim) {
        anim.addEventListener("finish", done, { once: true });
        anim.addEventListener("cancel", done, { once: true });
      } else {
        done();
      }
    });
  },

  // transition: a FLIP helper. Measure el, run fn() (which mutates layout/DOM),
  // measure again, then animate from the old box to the new one so layout
  // changes glide instead of jumping. Reduced-motion: just run fn().
  transition(el, fn) {
    if (typeof fn !== "function") return;
    if (!el || !motionOn || typeof el.getBoundingClientRect !== "function") { fn(); return; }
    const first = el.getBoundingClientRect();
    fn();
    const last = el.getBoundingClientRect();
    const dx = first.left - last.left;
    const dy = first.top - last.top;
    const sx = last.width ? first.width / last.width : 1;
    const sy = last.height ? first.height / last.height : 1;
    // No meaningful delta — nothing to animate.
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) return;
    animate(el, [
      { transformOrigin: "top left", transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
      { transformOrigin: "top left", transform: "translate(0, 0) scale(1, 1)" },
    ], { duration: DUR, easing: EASE_SETTLE });
  },
};

export default motion;
