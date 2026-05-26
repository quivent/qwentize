// router.js — hash router. Reads #/<id>, looks up the view in the registry,
// lazy-imports + mounts it into the given root, tears down the previous view.
// FROZEN. Do not edit. (DESIGN_SYSTEM.md §5)

import { views, loadView } from "../registry.js";
import { clear } from "./dom.js";

export function createRouter({ root, ctx, onChange }) {
  let current = null;     // { id, cleanup }
  let token = 0;

  async function go(id) {
    if (!views[id]) id = "chat";
    const myToken = ++token;
    if (current?.cleanup) { try { current.cleanup(); } catch (e) { console.error("view cleanup", e); } }
    clear(root);
    root.setAttribute("data-view", id);
    let mod;
    try { mod = await loadView(id); }
    catch (e) {
      console.error("failed to load view", id, e);
      root.appendChild(Object.assign(document.createElement("div"), { className: "view-error", textContent: "Failed to load view: " + id }));
      return;
    }
    if (myToken !== token) return;   // a newer navigation superseded us
    const view = mod.default;
    let cleanup;
    try { cleanup = await view.mount(root, ctx); }
    catch (e) { console.error("view mount", id, e); }
    current = { id, cleanup };
    if (onChange) onChange(view);
  }

  function fromHash() {
    const id = (location.hash.replace(/^#\/?/, "") || "chat").split("/")[0];
    go(id);
  }

  function navigate(id) {
    if (location.hash === "#/" + id) fromHash();
    else location.hash = "#/" + id;
  }

  window.addEventListener("hashchange", fromHash);
  return { start: fromHash, navigate, get current() { return current?.id; } };
}
