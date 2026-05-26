// shell.js — PLACEHOLDER (agent 10). App shell: topbar, rail, #view-root, dock.
// Returns { viewRoot, setActive(id), setTitle(text) }. Agent 10 makes it beautiful.
import { navItems } from "../registry.js";
export function mountShell(appEl, ctx) {
  const railLinks = navItems().map((n) =>
    ctx.el("a.app-rail__item", { href: "#/" + n.id, dataset: { view: n.id }, title: n.title, "aria-label": n.title },
      ctx.icon(n.icon, { size: 22 }))
  );
  const title = ctx.el("h1.app-topbar__title", { text: "qwentize" });
  const rail = ctx.el("nav.app-rail", { "aria-label": "Primary" }, ctx.el("div.app-rail__crest", { text: "Q" }), ...railLinks);
  const topbar = ctx.el("header.app-topbar", title);
  const viewRoot = ctx.el("main#view-root.app-canvas", { tabindex: "-1" });
  const dock = ctx.el("aside.app-dock", { "aria-label": "Ticker" });
  appEl.replaceChildren(topbar, rail, viewRoot, dock);
  return {
    viewRoot,
    setTitle: (t) => { title.textContent = t; },
    setActive: (id) => railLinks.forEach((a) => a.toggleAttribute("aria-current", a.dataset.view === id)),
  };
}
