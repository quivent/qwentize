// services.js — PLACEHOLDER (agent 23). Cross-cutting polling + accounting.
export function startServices(ctx) {
  // agent 23: poll /health, /models, /metrics, /slots; compute session cost &
  // MTP savings into store.session; expose start/stop. Keep it resilient to 404s.
  ctx.api.health().then((h) => ctx.store.set("health", h)).catch(() => {});
  ctx.api.models().then((m) => { if (m[0]) ctx.store.set("model", ctx.store.get("model") || m[0].id); }).catch(() => {});
  return () => {};
}
