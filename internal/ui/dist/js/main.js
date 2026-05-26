// main.js — application bootstrap. FROZEN orchestration; do not edit. Builds the
// shared `ctx`, mounts the shell, starts the router, ambient FX, and services.
// Module authors: you receive `ctx` in mount(); never reach around it.

import { store } from "./core/store.js";
import { api, setBaseResolver } from "./core/api.js";
import { el, icon, clear, frag, on } from "./core/dom.js";
import { fmt } from "./core/format.js";
import { createToast } from "./core/toast.js";
import { createRouter } from "./core/router.js";

import { motion } from "./core/motion.js";       // agent 5
import { viz } from "./viz/index.js";             // agent 4
import { startServices } from "./core/services.js"; // agent 23
import { mountShell } from "./components/shell.js"; // agent 10
import { startAurum } from "./visuals/liquidgold.js"; // agent 1
import { mountPalette } from "./components/palette.js"; // agent 11
import { startOnboarding } from "./components/onboarding.js"; // integration — first-run tour

function boot() {
  // theme
  document.documentElement.setAttribute("data-theme", store.get("theme") || "aurum");
  store.subscribe("theme", (t) => document.documentElement.setAttribute("data-theme", t || "aurum"));

  // endpoint base resolution (default: same-origin proxy)
  setBaseResolver(() => store.get("endpoint")?.base || "");

  const toast = createToast(document.getElementById("toast-root"));

  const ctx = {
    store, api, el, icon, clear, frag, on, fmt, toast, motion, viz,
    navigate: (id) => { location.hash = "#/" + id; },
  };

  // ambient generative background (degrades silently)
  try { startAurum(document.getElementById("fx-aurum"), ctx); } catch (e) { console.warn("aurum fx", e); }

  // shell chrome -> { viewRoot, setActive(id), setTitle(text) }
  const appEl = document.getElementById("app");
  const shell = mountShell(appEl, ctx);
  appEl.removeAttribute("aria-busy");

  const router = createRouter({
    root: shell.viewRoot,
    ctx,
    onChange: (view) => { shell.setActive?.(view.id); shell.setTitle?.(view.title); document.title = "qwentize · " + view.title; },
  });
  router.start();

  // command palette (⌘K / Ctrl-K)
  try { mountPalette(document.getElementById("palette-root"), ctx); } catch (e) { console.warn("palette", e); }

  // cross-cutting services: health/metrics polling, session cost accounting
  try { startServices(ctx); } catch (e) { console.warn("services", e); }

  // first-run guided tour (shows once; persists prefs.onboarded). Guarded so a
  // failure here never blocks boot.
  try { startOnboarding(ctx); } catch (e) { console.warn("onboarding", e); }

  // expose for debugging only
  window.__qz = { store, api, ctx };
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
else boot();
