// toast.js — transient notifications. Foundation-owned. ctx.toast(msg, kind).
// kind: 'info' (default) | 'gold' | 'jade' | 'loss'. Auto-dismiss; stacking.
import { el, icon } from "./dom.js";

export function createToast(root) {
  const KIND_ICON = { info: "info", gold: "coin", jade: "check", loss: "warn" };
  return function toast(msg, kind = "info") {
    const node = el("div.toast.toast--" + kind, { role: "status" },
      icon(KIND_ICON[kind] || "info", { size: 16, class: "toast__icon" }),
      el("span.toast__msg", { text: String(msg) })
    );
    root.appendChild(node);
    requestAnimationFrame(() => node.classList.add("is-in"));
    const ttl = kind === "loss" ? 6000 : 3600;
    const t = setTimeout(dismiss, ttl);
    node.addEventListener("click", dismiss);
    function dismiss() { clearTimeout(t); node.classList.remove("is-in"); node.classList.add("is-out"); setTimeout(() => node.remove(), 280); }
    return dismiss;
  };
}
