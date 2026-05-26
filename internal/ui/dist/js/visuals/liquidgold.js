// liquidgold.js — agent 1. Ambient generative gold background ("Aurum").
//
// A single full-screen fragment shader paints a slow, low-contrast molten-gold
// aurora / liquid-metal field: domain-warped fractal value noise, palette
// derived from the Aurum tokens (gold-bright/gold/gold-deep/gold-ember over
// obsidian). It is deliberately subtle — expensive ambient lighting, not a
// screensaver — so UI text stays readable above it.
//
// Robustness:
//   • No WebGL OR prefers-reduced-motion → a beautiful STILL radial gold glow
//     painted once (canvas 2d, with a CSS gradient as the ultimate fallback).
//   • devicePixelRatio capped at 1.5, animation throttled to ~30fps.
//   • Pauses on tab hidden (visibilitychange) and resumes on focus.
//   • Handles WebGL context loss/restore and is resize-aware (ResizeObserver).
//
// Export: startAurum(canvas, ctx) -> cleanup()
//
// Colors live ONLY inside the shader/2d fallback source here (allowed); CSS
// stays token-driven. Values mirror tokens.css: #F6DF9A #D9B45A #A6802F #6E531A.

const DPR_CAP = 1.5;
const FRAME_MS = 1000 / 30; // ~30fps

const VERT_SRC = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

// Domain-warped fractal value-noise gold field. Kept low-contrast and dark so
// it reads as ambient lighting behind obsidian UI surfaces.
const FRAG_SRC = `
precision highp float;

uniform vec2  uRes;
uniform float uTime;

// Aurum palette (mirrors tokens.css). Linear-ish RGB.
const vec3 OBSIDIAN  = vec3(0.027, 0.031, 0.043); // #07080B
const vec3 EMBER     = vec3(0.431, 0.325, 0.102); // #6E531A
const vec3 GOLD_DEEP = vec3(0.651, 0.502, 0.184); // #A6802F
const vec3 GOLD      = vec3(0.851, 0.706, 0.353); // #D9B45A
const vec3 GOLD_HI   = vec3(0.965, 0.875, 0.604); // #F6DF9A

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 345.45));
  p += dot(p, p + 34.345);
  return fract(p.x * p.y);
}

// smooth value noise
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i + vec2(0.0, 0.0));
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float sum = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 5; i++) {
    sum += amp * vnoise(p);
    p = rot * p * 2.02;
    amp *= 0.5;
  }
  return sum;
}

// domain-warped fbm — gives the slow liquid-metal flow
float warped(vec2 p, float t, inout vec2 q) {
  q = vec2(
    fbm(p + vec2(0.0, 0.0) + 0.12 * t),
    fbm(p + vec2(5.2, 1.3) - 0.10 * t)
  );
  vec2 r = vec2(
    fbm(p + 3.4 * q + vec2(1.7, 9.2) + 0.05 * t),
    fbm(p + 3.4 * q + vec2(8.3, 2.8) - 0.06 * t)
  );
  return fbm(p + 2.6 * r);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uRes.xy;
  float aspect = uRes.x / max(uRes.y, 1.0);
  vec2 p = uv;
  p.x *= aspect;

  float t = uTime * 0.06; // very slow

  vec2 q = vec2(0.0);
  float f = warped(p * 1.6, t, q);

  // bias the molten light toward the top-right (matches the still glow)
  vec2 src = vec2(0.72 * aspect, 0.04);
  float d = distance(p, src);
  float glow = exp(-d * d * 1.15);

  // combine field + directional glow, keep contrast gentle
  float v = f * 0.62 + length(q) * 0.18 + glow * 0.55;
  v = clamp(v, 0.0, 1.0);

  // palette ramp: obsidian -> ember -> gold-deep -> gold -> highlight
  vec3 col = OBSIDIAN;
  col = mix(col, EMBER,     smoothstep(0.18, 0.42, v));
  col = mix(col, GOLD_DEEP, smoothstep(0.40, 0.62, v));
  col = mix(col, GOLD,      smoothstep(0.60, 0.80, v));
  col = mix(col, GOLD_HI,   smoothstep(0.80, 0.96, v) * 0.85);

  // overall dimming so it stays an ambient wash, never a screensaver
  float intensity = 0.34;
  col *= intensity;

  // gentle vignette so edges sink into the void (edge0 < edge1 for GLSL ES)
  float vig = 1.0 - smoothstep(0.30, 1.35, length(uv - 0.5) * 1.25);
  col *= mix(0.55, 1.0, vig);

  // faint highlight tint where the warp is brightest
  col += GOLD_HI * pow(glow, 2.2) * 0.05;

  gl_FragColor = vec4(col, 1.0);
}
`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error("aurum shader compile: " + log);
  }
  return sh;
}

function buildProgram(gl) {
  const vs = compile(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error("aurum link: " + log);
  }
  return prog;
}

// Still, one-shot radial gold glow for fallback / reduced-motion. Painted in
// device pixels; mirrors the shader's top-right molten source.
function paintStill(canvas) {
  const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
  const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
  const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext("2d");
  if (!c) {
    // ultimate fallback: leave the CSS background (liquidgold.css) to show.
    return false;
  }
  // obsidian base
  c.fillStyle = "#07080B";
  c.fillRect(0, 0, w, h);

  // main molten glow, top-right
  const g1 = c.createRadialGradient(
    w * 0.74, h * 0.02, 0,
    w * 0.74, h * 0.02, Math.max(w, h) * 0.95
  );
  g1.addColorStop(0.0, "rgba(246,223,154,0.20)");
  g1.addColorStop(0.18, "rgba(217,180,90,0.16)");
  g1.addColorStop(0.42, "rgba(166,128,47,0.10)");
  g1.addColorStop(0.70, "rgba(110,83,26,0.045)");
  g1.addColorStop(1.0, "rgba(7,8,11,0.0)");
  c.fillStyle = g1;
  c.fillRect(0, 0, w, h);

  // secondary deep pool, lower-left, for asymmetry/depth
  const g2 = c.createRadialGradient(
    w * 0.18, h * 0.92, 0,
    w * 0.18, h * 0.92, Math.max(w, h) * 0.70
  );
  g2.addColorStop(0.0, "rgba(166,128,47,0.075)");
  g2.addColorStop(0.5, "rgba(110,83,26,0.03)");
  g2.addColorStop(1.0, "rgba(7,8,11,0.0)");
  c.fillStyle = g2;
  c.fillRect(0, 0, w, h);

  return true;
}

function prefersReducedMotion() {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

export function startAurum(canvas, ctx) {
  if (!canvas) return () => {};

  const teardown = [];
  let disposed = false;

  // ── Still fallback path (no WebGL or reduced motion) ──────────────────────
  function runStill() {
    const ok = paintStill(canvas);
    if (!ok) {
      // canvas 2d unavailable — lean on CSS gradient in liquidgold.css.
      canvas.classList.add("fx-aurum-css-fallback");
    }
    let rsTimer = 0;
    const repaint = () => {
      if (disposed) return;
      clearTimeout(rsTimer);
      rsTimer = setTimeout(() => { if (!disposed) paintStill(canvas); }, 120);
    };
    let ro = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(repaint);
      ro.observe(canvas);
    } else {
      window.addEventListener("resize", repaint);
    }
    return () => {
      clearTimeout(rsTimer);
      if (ro) ro.disconnect();
      else window.removeEventListener("resize", repaint);
    };
  }

  if (prefersReducedMotion()) {
    const stop = runStill();
    return () => { disposed = true; stop && stop(); };
  }

  // ── Try WebGL ─────────────────────────────────────────────────────────────
  const glOpts = { antialias: false, depth: false, stencil: false, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: "low-power" };
  let gl = null;
  try {
    gl = canvas.getContext("webgl", glOpts) || canvas.getContext("experimental-webgl", glOpts);
  } catch {
    gl = null;
  }
  if (!gl) {
    const stop = runStill();
    return () => { disposed = true; stop && stop(); };
  }

  // GL resources (rebuilt on context restore)
  let prog = null;
  let buf = null;
  let uRes = null;
  let uTime = null;
  let aPos = -1;
  let glLost = false;

  function buildGL() {
    prog = buildProgram(gl);
    buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    // full-screen triangle pair
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW
    );
    aPos = gl.getAttribLocation(prog, "aPos");
    uRes = gl.getUniformLocation(prog, "uRes");
    uTime = gl.getUniformLocation(prog, "uTime");
  }

  try {
    buildGL();
  } catch (e) {
    // Shader failed to compile/link — degrade gracefully to the still glow.
    // Ambient fx is non-critical, so we stay quiet beyond a console warning.
    console.warn("aurum: shader unavailable, using still fallback", e && e.message);
    const stop = runStill();
    return () => { disposed = true; stop && stop(); };
  }

  let vw = 1;
  let vh = 1;
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (w === vw && h === vh) return;
    vw = w; vh = h;
    canvas.width = w;
    canvas.height = h;
    if (gl) gl.viewport(0, 0, w, h);
  }
  resize();

  const start = performance.now();
  let last = 0;
  let raf = 0;
  let paused = false;

  function frame(now) {
    raf = 0;
    if (disposed || paused || glLost) return;
    if (now - last >= FRAME_MS) {
      last = now;
      resize();
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(uRes, vw, vh);
      gl.uniform1f(uTime, (now - start) / 1000);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    raf = requestAnimationFrame(frame);
  }
  function schedule() {
    if (!raf && !paused && !disposed && !glLost) raf = requestAnimationFrame(frame);
  }
  schedule();

  // ── Pause when tab hidden / window blurred ────────────────────────────────
  function onVisibility() {
    paused = document.hidden;
    if (paused) {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
    } else {
      last = 0; // force an immediate redraw
      schedule();
    }
  }
  document.addEventListener("visibilitychange", onVisibility);
  teardown.push(() => document.removeEventListener("visibilitychange", onVisibility));

  // ── Context loss / restore ────────────────────────────────────────────────
  function onLost(e) {
    e.preventDefault();
    glLost = true;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
  }
  function onRestored() {
    glLost = false;
    vw = 1; vh = 1; // force resize/reupload
    try {
      buildGL();
      resize();
      last = 0;
      schedule();
    } catch (err) {
      console.warn("aurum: context restore failed", err && err.message);
    }
  }
  canvas.addEventListener("webglcontextlost", onLost, false);
  canvas.addEventListener("webglcontextrestored", onRestored, false);
  teardown.push(() => canvas.removeEventListener("webglcontextlost", onLost, false));
  teardown.push(() => canvas.removeEventListener("webglcontextrestored", onRestored, false));

  // ── Resize awareness ──────────────────────────────────────────────────────
  let ro = null;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => { resize(); last = 0; schedule(); });
    ro.observe(canvas);
    teardown.push(() => ro.disconnect());
  } else {
    const onWinResize = () => { resize(); last = 0; schedule(); };
    window.addEventListener("resize", onWinResize);
    teardown.push(() => window.removeEventListener("resize", onWinResize));
  }

  // ── React to a live reduced-motion toggle: freeze to still glow ──────────-
  let mql = null;
  try {
    mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onMQ = (ev) => {
      if (ev.matches) {
        // User switched motion off mid-session. The canvas is already a WebGL
        // context (can't get a 2d context from it), so render ONE final frame
        // and stop the animation loop — a frozen gold field is the still image.
        if (!glLost && gl && prog) {
          resize();
          gl.useProgram(prog);
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.enableVertexAttribArray(aPos);
          gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
          gl.uniform2f(uRes, vw, vh);
          gl.uniform1f(uTime, (performance.now() - start) / 1000);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        paused = true;
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
      } else {
        paused = false;
        vw = 1; vh = 1;
        resize();
        last = 0;
        schedule();
      }
    };
    if (mql.addEventListener) mql.addEventListener("change", onMQ);
    else if (mql.addListener) mql.addListener(onMQ);
    teardown.push(() => {
      if (!mql) return;
      if (mql.removeEventListener) mql.removeEventListener("change", onMQ);
      else if (mql.removeListener) mql.removeListener(onMQ);
    });
  } catch { /* matchMedia unavailable: ignore */ }

  // ── Cleanup ────────────────────────────────────────────────────────────────
  return function cleanup() {
    disposed = true;
    paused = true;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    for (const fn of teardown) { try { fn(); } catch {} }
    teardown.length = 0;
    try {
      if (gl) {
        if (buf) gl.deleteBuffer(buf);
        if (prog) gl.deleteProgram(prog);
        const ext = gl.getExtension("WEBGL_lose_context");
        if (ext) ext.loseContext();
      }
    } catch {}
    gl = null; prog = null; buf = null;
  };
}
