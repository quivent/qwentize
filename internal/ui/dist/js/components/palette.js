// palette.js — PLACEHOLDER (agent 11). ⌘K command palette.
import { navItems } from "../registry.js";
export function mountPalette(root, ctx) {
  window.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      const id = prompt("Go to view: " + navItems().map((n) => n.id).join(", "));
      if (id) ctx.navigate(id.trim());
    }
  });
  return () => {};
}
