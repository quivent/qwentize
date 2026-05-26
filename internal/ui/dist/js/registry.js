// registry.js — the canonical view registry. Maps view id -> lazy importer +
// static nav metadata (so the rail can render before views load). FROZEN: each
// view module's default export is the source of truth for title/icon/order;
// the metadata here is a fast-path mirror kept in sync by integration (agent 25).
// Do not remove entries. (DESIGN_SYSTEM.md §5)

export const views = {
  chat:     { import: () => import("./views/chat.js"),     title: "Atrium",   icon: "chat",     nav: true, order: 0 },
  spec:     { import: () => import("./views/spec.js"),     title: "Quiver",   icon: "arrow",    nav: true, order: 1 },
  economy:  { import: () => import("./views/economy.js"),  title: "Mint",     icon: "coin",     nav: true, order: 2 },
  treasury: { import: () => import("./views/treasury.js"), title: "Treasury", icon: "vault",    nav: true, order: 3 },
  ledger:   { import: () => import("./views/ledger.js"),   title: "Ledger",   icon: "ledger",   nav: true, order: 4 },
  metrics:  { import: () => import("./views/metrics.js"),  title: "Engine",   icon: "gauge",    nav: true, order: 5 },
  pipeline: { import: () => import("./views/pipeline.js"), title: "Pipeline", icon: "flow",     nav: true, order: 6 },
  forge:    { import: () => import("./views/forge.js"),    title: "Forge",    icon: "anvil",    nav: true, order: 7 },
  train:    { import: () => import("./views/train.js"),    title: "Studio",   icon: "spark",    nav: true, order: 8 },
  envision: { import: () => import("./views/envision.js"), title: "Vision",   icon: "eye",      nav: true, order: 9 },
};

const cache = new Map();
export async function loadView(id) {
  if (!views[id]) throw new Error("unknown view " + id);
  if (!cache.has(id)) cache.set(id, await views[id].import());
  return cache.get(id);
}

export function navItems() {
  return Object.entries(views)
    .filter(([, v]) => v.nav)
    .sort((a, b) => a[1].order - b[1].order)
    .map(([id, v]) => ({ id, title: v.title, icon: v.icon }));
}
