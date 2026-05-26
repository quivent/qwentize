// abundance.js — the abundance particle field (signature visual, agent 2).
//
// Rising golden motes / embers / coins-of-light that drift slowly upward and
// fade — wealth as growth/yield. A calm, low-density signature visual that
// other views (chat empty state, treasury/economy headers) drop behind hero
// areas. Vanilla ES module, no deps, offline, zero runtime network.
//
//   mountAbundance(el, ctx, opts) -> cleanup fn
//     The returned cleanup fn is also exposed as `.destroy` on a handle object
//     that carries `.update(opts)` for live re-tuning. The handle is attached
//     to the returned function so callers can use either style:
//       const stop = mountAbundance(el, ctx);  stop();
//       const stop = mountAbundance(el, ctx);  stop.update({hue:'jade'}); stop.destroy();
//
//   opts:
//     density     0..~1.5  particle count scale (default 0.6 — restrained)
//     rise        speed multiplier for upward drift (default 1)
//     hue         'gold' | 'jade'                     (default 'gold')
//     interactive cursor gathers/repels motes gently  (default false)
//
// Performance contract:
//   - DPR-aware, capped at 2.
//   - single requestAnimationFrame loop.
//   - paused when offscreen (IntersectionObserver) and when tab hidden
//     (visibilitychange). RAF fully stopped on cleanup.
//   - reduced-motion: a single sparse STATIC scatter of glowing motes, no loop.

const DPR_CAP = 2;

// Palette stops keyed by hue. Values are plain rgb triplets so we can compose
// alpha at draw time; sourced from the design tokens (--gold*, --jade*).
const PALETTES = {
  gold: [
    [246, 223, 154], // --gold-bright
    [217, 180, 90], //  --gold
    [166, 128, 47], //  --gold-deep
  ],
  jade: [
    [173, 240, 196], // pale jade highlight
    [74, 222, 128], //  --jade
    [31, 164, 99], //   --jade-deep
  ],
};

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function rand(a, b) {
  return a + Math.random() * (b - a);
}

function pick(arr) {
  return arr[(Math.random() * arr.length) | 0];
}

export function mountAbundance(el, ctx, opts = {}) {
  if (!el || typeof document === "undefined") return () => {};

  // ── configuration (live-mutable via update()) ─────────────────────────────
  const cfg = {
    density: 0.6,
    rise: 1,
    hue: "gold",
    interactive: false,
  };
  function applyOpts(next) {
    if (!next) return;
    if (typeof next.density === "number") cfg.density = clamp(next.density, 0, 3);
    if (typeof next.rise === "number") cfg.rise = clamp(next.rise, 0, 6);
    if (next.hue === "gold" || next.hue === "jade") cfg.hue = next.hue;
    if (typeof next.interactive === "boolean") cfg.interactive = next.interactive;
  }
  applyOpts(opts);

  // ── host + canvas ─────────────────────────────────────────────────────────
  const host = document.createElement("div");
  host.className = "fx-abundance";
  const canvas = document.createElement("canvas");
  host.appendChild(canvas);
  el.appendChild(host);

  const c2d = canvas.getContext("2d");
  if (!c2d) {
    // No 2D context — leave the soft CSS wash as a graceful fallback.
    el.removeChild(host);
    const noop = () => {};
    noop.update = () => {};
    noop.destroy = noop;
    return noop;
  }

  function syncHueClass() {
    host.classList.toggle("fx-abundance--jade", cfg.hue === "jade");
    host.classList.toggle("fx-abundance--interactive", !!cfg.interactive);
  }
  syncHueClass();

  // ── reduced-motion detection ───────────────────────────────────────────────
  const mq =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;
  const motionLib = ctx && ctx.motion;
  function prefersMotion() {
    if (motionLib && typeof motionLib.prefersMotion === "function") {
      try {
        return motionLib.prefersMotion();
      } catch {
        /* fall through */
      }
    }
    return !(mq && mq.matches);
  }

  // ── sizing (DPR-aware) ─────────────────────────────────────────────────────
  let cssW = 0;
  let cssH = 0;
  let dpr = 1;

  function measure() {
    const r = el.getBoundingClientRect();
    cssW = Math.max(1, Math.round(r.width));
    cssH = Math.max(1, Math.round(r.height));
    dpr = clamp(window.devicePixelRatio || 1, 1, DPR_CAP);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = cssW + "px";
    canvas.style.height = cssH + "px";
  }

  // target particle count from area + density (calm, low-density)
  function targetCount() {
    const area = cssW * cssH;
    // ~1 mote per 14k px², scaled by density. Hard caps keep it tasteful/fast.
    const base = (area / 14000) * cfg.density;
    return clamp(Math.round(base), 6, 140);
  }

  // ── particle model ──────────────────────────────────────────────────────────
  // Each mote: position, radius, base brightness, vertical speed, horizontal
  // sway (sine), a phase, a depth (parallax), and a life cycle for fade.
  const motes = [];

  function spawn(initial) {
    const depth = rand(0.35, 1); // near (1) drifts faster & larger; far is subtle
    const m = {
      x: rand(0, cssW),
      // when not initial, spawn just below the visible field so it rises in
      y: initial ? rand(0, cssH) : cssH + rand(4, cssH * 0.25),
      r: rand(0.6, 2.4) * (0.6 + depth * 0.7),
      depth,
      vy: rand(10, 26) * (0.55 + depth * 0.7), // px/sec upward
      swayAmp: rand(4, 18) * depth,
      swayFreq: rand(0.18, 0.5),
      phase: rand(0, Math.PI * 2),
      // life lets us fade in at birth and out near the top
      life: 0,
      ttl: rand(6, 16),
      color: pick(PALETTES[cfg.hue] || PALETTES.gold),
      // a few rare brighter "coins of light"
      coin: Math.random() < 0.06,
    };
    if (m.coin) {
      m.r *= rand(1.6, 2.3);
      m.vy *= 0.8;
    }
    return m;
  }

  function reseed(initial) {
    motes.length = 0;
    const n = targetCount();
    for (let i = 0; i < n; i++) motes.push(spawn(initial));
  }

  // ── pointer (optional gentle interactivity) ─────────────────────────────────
  const pointer = { x: -9999, y: -9999, active: false };
  function onPointerMove(e) {
    const r = el.getBoundingClientRect();
    pointer.x = e.clientX - r.left;
    pointer.y = e.clientY - r.top;
    pointer.active = true;
  }
  function onPointerLeave() {
    pointer.active = false;
    pointer.x = -9999;
    pointer.y = -9999;
  }

  // ── drawing ─────────────────────────────────────────────────────────────────
  function drawMote(m, alpha) {
    const px = m.x * dpr;
    const py = m.y * dpr;
    const pr = Math.max(0.5, m.r * dpr);
    const [cr, cg, cb] = m.color;
    // soft additive glow via radial gradient halo + bright core
    const halo = pr * (m.coin ? 5.5 : 4);
    const g = c2d.createRadialGradient(px, py, 0, px, py, halo);
    const a = clamp(alpha, 0, 1);
    g.addColorStop(0, `rgba(${cr},${cg},${cb},${0.9 * a})`);
    g.addColorStop(0.25, `rgba(${cr},${cg},${cb},${0.4 * a})`);
    g.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
    c2d.fillStyle = g;
    c2d.beginPath();
    c2d.arc(px, py, halo, 0, Math.PI * 2);
    c2d.fill();
    // crisp bright core
    c2d.fillStyle = `rgba(255,250,235,${0.85 * a})`;
    c2d.beginPath();
    c2d.arc(px, py, pr * 0.6, 0, Math.PI * 2);
    c2d.fill();
  }

  function paintStatic() {
    // reduced-motion: a single sparse static scatter, no loop, dimmer + fewer
    c2d.clearRect(0, 0, canvas.width, canvas.height);
    c2d.globalCompositeOperation = "lighter";
    const palette = PALETTES[cfg.hue] || PALETTES.gold;
    const area = cssW * cssH;
    const n = clamp(Math.round((area / 26000) * cfg.density), 5, 60);
    // deterministic-ish but pleasant scatter
    for (let i = 0; i < n; i++) {
      const m = {
        x: rand(0, cssW),
        y: rand(cssH * 0.05, cssH * 0.95),
        r: rand(0.7, 2.2),
        color: pick(palette),
        coin: Math.random() < 0.05,
      };
      drawMote(m, rand(0.35, 0.8));
    }
    c2d.globalCompositeOperation = "source-over";
  }

  // ── animation loop ───────────────────────────────────────────────────────────
  let rafId = 0;
  let last = 0;
  let running = false;
  let inView = true;
  let pageVisible =
    typeof document.visibilityState === "string"
      ? document.visibilityState !== "hidden"
      : true;
  let staticMode = !prefersMotion();

  function frame(now) {
    rafId = 0;
    if (!running) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
    last = now;

    c2d.clearRect(0, 0, canvas.width, canvas.height);
    c2d.globalCompositeOperation = "lighter";

    const riseK = cfg.rise;
    const px = pointer.x;
    const py = pointer.y;
    const interactive = cfg.interactive && pointer.active;

    for (let i = 0; i < motes.length; i++) {
      const m = motes[i];
      m.life += dt;
      m.phase += dt * m.swayFreq;

      // rise + horizontal turbulence/sway (sine)
      m.y -= m.vy * riseK * dt;
      const sway = Math.sin(m.phase) * m.swayAmp;
      let x = m.x + sway;

      // optional gentle interaction: motes ease away from the cursor
      if (interactive) {
        const dx = x - px;
        const dy = m.y - py;
        const d2 = dx * dx + dy * dy;
        const R = 120;
        if (d2 < R * R) {
          const d = Math.sqrt(d2) || 1;
          const f = (1 - d / R) * 14 * dt * 60;
          m.x += (dx / d) * f * m.depth;
        }
      }

      // life-based fade: fade in over first second, fade out over last 1.5s,
      // also fade as it approaches the top of the field.
      const fadeIn = clamp(m.life / 1.0, 0, 1);
      const fadeOut = clamp((m.ttl - m.life) / 1.5, 0, 1);
      const topFade = clamp(m.y / (cssH * 0.85), 0, 1);
      const alpha = fadeIn * fadeOut * (0.35 + topFade * 0.65) * m.depth;

      if (alpha > 0.002 && m.y > -20) {
        drawMote({ ...m, x }, alpha);
      }

      // recycle when expired or risen past the top
      if (m.life >= m.ttl || m.y < -20) {
        motes[i] = spawn(false);
      }
    }

    c2d.globalCompositeOperation = "source-over";
    rafId = requestAnimationFrame(frame);
  }

  function shouldRun() {
    return inView && pageVisible && !staticMode;
  }

  function start() {
    if (running || !shouldRun()) return;
    running = true;
    last = 0;
    rafId = requestAnimationFrame(frame);
  }

  function stop() {
    running = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function rebuild() {
    measure();
    staticMode = !prefersMotion();
    if (staticMode) {
      stop();
      paintStatic();
    } else {
      reseed(true);
      // re-evaluate run conditions and (re)start the loop
      if (shouldRun()) start();
      else c2d.clearRect(0, 0, canvas.width, canvas.height);
    }
  }

  // ── observers / listeners ────────────────────────────────────────────────────
  let io = null;
  if (typeof IntersectionObserver === "function") {
    io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) inView = e.isIntersecting;
        if (staticMode) return;
        if (shouldRun()) start();
        else stop();
      },
      { threshold: 0 }
    );
    io.observe(el);
  }

  let ro = null;
  if (typeof ResizeObserver === "function") {
    let rt = 0;
    ro = new ResizeObserver(() => {
      // debounce resize storms
      if (rt) clearTimeout(rt);
      rt = setTimeout(rebuild, 120);
    });
    ro.observe(el);
  }

  function onVisibility() {
    pageVisible = document.visibilityState !== "hidden";
    if (staticMode) return;
    if (shouldRun()) start();
    else stop();
  }
  document.addEventListener("visibilitychange", onVisibility);

  function onMotionChange() {
    rebuild();
  }
  if (mq) {
    if (typeof mq.addEventListener === "function")
      mq.addEventListener("change", onMotionChange);
    else if (typeof mq.addListener === "function") mq.addListener(onMotionChange);
  }

  if (cfg.interactive) {
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerleave", onPointerLeave);
  }

  // ── initial paint ─────────────────────────────────────────────────────────────
  rebuild();

  // ── teardown + handle ──────────────────────────────────────────────────────────
  let destroyed = false;
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    stop();
    if (io) {
      io.disconnect();
      io = null;
    }
    if (ro) {
      ro.disconnect();
      ro = null;
    }
    document.removeEventListener("visibilitychange", onVisibility);
    if (mq) {
      if (typeof mq.removeEventListener === "function")
        mq.removeEventListener("change", onMotionChange);
      else if (typeof mq.removeListener === "function")
        mq.removeListener(onMotionChange);
    }
    el.removeEventListener("pointermove", onPointerMove);
    el.removeEventListener("pointerleave", onPointerLeave);
    motes.length = 0;
    if (host.parentNode === el) el.removeChild(host);
  }

  function update(next) {
    if (destroyed) return;
    const prevHue = cfg.hue;
    const prevInteractive = cfg.interactive;
    applyOpts(next);
    syncHueClass();
    // (re)wire pointer listeners if interactivity toggled
    if (cfg.interactive !== prevInteractive) {
      if (cfg.interactive) {
        el.addEventListener("pointermove", onPointerMove);
        el.addEventListener("pointerleave", onPointerLeave);
      } else {
        el.removeEventListener("pointermove", onPointerMove);
        el.removeEventListener("pointerleave", onPointerLeave);
        onPointerLeave();
      }
    }
    // recolor / re-tune existing motes; reseed if density or hue changed
    const palette = PALETTES[cfg.hue] || PALETTES.gold;
    if (cfg.hue !== prevHue) for (const m of motes) m.color = pick(palette);
    // density change → rebuild count; hue change in static mode → repaint
    if (staticMode) {
      paintStatic();
    } else {
      const want = targetCount();
      while (motes.length < want) motes.push(spawn(true));
      if (motes.length > want) motes.length = want;
    }
  }

  // Return the cleanup fn, with .update/.destroy attached so callers may use
  // either the function form or the handle form.
  const cleanup = () => destroy();
  cleanup.update = update;
  cleanup.destroy = destroy;
  return cleanup;
}

export default mountAbundance;
