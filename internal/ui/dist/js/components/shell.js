// shell.js — the qwentize app shell (agent 10). Aurum theme: molten gold over
// obsidian. Builds the persistent chrome — topbar, left rail, view canvas, and
// the ledger ticker dock — into #app.app-shell.
//
// Contract (FROZEN): mountShell(appEl, ctx) -> { viewRoot, setActive(id),
// setTitle(text) }. `viewRoot` MUST be <main id="view-root" class="app-canvas"
// tabindex="-1">. main.js calls this once at boot; router.js drives setActive /
// setTitle on navigation.
//
// Vanilla, no deps, offline. DOM via ctx.el / ctx.icon. CSS lives in
// css/layout.css, scoped under .app-shell.

import { navItems } from "../registry.js";
import { crest } from "../visuals/crest.js";

export function mountShell(appEl, ctx) {
  const { el, icon, store, api, fmt, toast } = ctx;

  // ── teardown registry (kept for hygiene though shell lives for app lifetime)
  const cleanups = [];
  const track = (off) => { if (typeof off === "function") cleanups.push(off); };

  // ───────────────────────────────────────────────────────────── LEFT RAIL ──
  // Crest at top, primary nav icons, theme toggle + settings at the bottom.
  let crestNode;
  try {
    crestNode = crest({ size: 34, title: "qwentize" });
  } catch {
    crestNode = icon("crown", { size: 26, title: "qwentize" });
  }
  const railCrest = el("a.app-rail__crest", {
    href: "#/chat",
    "aria-label": "qwentize · home",
    title: "qwentize",
  }, crestNode);

  const railLinks = navItems().map((n) =>
    el("a.app-rail__item", {
      href: "#/" + n.id,
      dataset: { view: n.id },
      title: n.title,
      "aria-label": n.title,
    },
      icon(n.icon, { size: 22 }),
      el("span.app-rail__tip", { "aria-hidden": "true", text: n.title }),
    )
  );

  const railNav = el("div.app-rail__nav", { role: "list" }, ...railLinks);

  // theme toggle: aurum ↔ platinum
  const themeBtn = el("button.app-rail__btn", {
    type: "button",
    title: "Toggle theme",
    "aria-label": "Toggle theme",
  }, icon("sparkles", { size: 20 }));
  const reflectTheme = (t) => {
    const platinum = t === "platinum";
    themeBtn.setAttribute("aria-pressed", platinum ? "true" : "false");
    themeBtn.title = platinum ? "Theme: Platinum — switch to Aurum" : "Theme: Aurum — switch to Platinum";
    themeBtn.setAttribute("aria-label", themeBtn.title);
  };
  track(store.subscribe("theme", reflectTheme));
  themeBtn.addEventListener("click", () => {
    const next = (store.get("theme") === "platinum") ? "aurum" : "platinum";
    store.set("theme", next);
    try { toast && toast(next === "platinum" ? "Platinum" : "Aurum", "gold"); } catch {}
  });

  // settings affordance — routes to a settings view if present, else a hint.
  const settingsBtn = el("a.app-rail__btn", {
    href: "#/settings",
    title: "Settings",
    "aria-label": "Settings",
  }, icon("settings", { size: 20 }));

  const railFoot = el("div.app-rail__foot", themeBtn, settingsBtn);

  const rail = el("nav.app-rail", { "aria-label": "Primary" },
    railCrest, railNav, railFoot);

  // ─────────────────────────────────────────────────────────────── TOPBAR ──
  const title = el("h1.app-topbar__title", { text: "qwentize" });

  // (a) endpoint switcher — dropdown of store.endpoints + online dot.
  const endpoint = buildEndpointSwitcher(ctx, track);

  // (b) model chip — opens a menu populated from api.models().
  const modelChip = buildModelMenu(ctx, track);

  // (c) live tok/s readout
  const tokVal = el("span.app-meter__val.tnum", { text: "—" });
  const tokReadout = el("div.app-meter", {
    title: "Decode throughput",
    "aria-label": "Throughput",
  },
    icon("bolt", { size: 14, class: "app-meter__icon" }),
    tokVal,
    el("span.app-meter__unit", { text: "tok/s" }),
  );
  track(store.subscribe("session", (s) => {
    const v = s && s.tokPerSec;
    tokVal.textContent = (v == null || isNaN(v) || v <= 0) ? "—" : Number(v).toFixed(1);
    tokReadout.classList.toggle("is-live", !!(v && v > 0));
  }));

  // (d) ⌘K palette trigger
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
  const paletteBtn = el("button.app-palettebtn", {
    type: "button",
    title: "Command palette",
    "aria-label": "Open command palette",
  },
    icon("search", { size: 16, class: "app-palettebtn__icon" }),
    el("span.app-palettebtn__hint", { "aria-hidden": "true", text: isMac ? "⌘K" : "Ctrl K" }),
  );
  paletteBtn.addEventListener("click", () => {
    try { window.dispatchEvent(new CustomEvent("qz:palette")); } catch {}
    try {
      window.dispatchEvent(new KeyboardEvent("keydown", {
        key: "k", code: "KeyK", metaKey: true, ctrlKey: true, bubbles: true,
      }));
    } catch {}
  });

  const topbarRight = el("div.app-topbar__cluster",
    endpoint.node, modelChip.node, tokReadout, paletteBtn);

  const topbar = el("header.app-topbar",
    el("div.app-topbar__lead", title),
    topbarRight);

  // ─────────────────────────────────────────────────────────────── CANVAS ──
  const viewRoot = el("main#view-root.app-canvas", { tabindex: "-1" });

  // ───────────────────────────────────────────────────────────────── DOCK ──
  const dockHud = el("div#dock-hud.app-dock__hud");

  // resilient fallback summary — always useful even if economy.mountHud absent.
  const dockFallback = buildDockFallback(ctx, track);

  const dock = el("aside.app-dock", { tabindex: "0", role: "region", "aria-label": "Ledger ticker" },
    el("div.app-dock__head",
      icon("scales", { size: 16, class: "app-dock__head-icon" }),
      el("span.app-dock__head-label", { text: "Ledger" }),
      el("span.chip.chip--gold.app-dock__live", { text: "live" }),
    ),
    dockHud,
    dockFallback.node,
  );

  // attempt to populate the HUD from the economy view (degrades silently)
  import("../views/economy.js")
    .then((m) => { if (m && typeof m.mountHud === "function") m.mountHud(dockHud, ctx); })
    .catch(() => {});

  // ── assemble the shell grid ──
  appEl.replaceChildren(topbar, rail, viewRoot, dock);

  // ─────────────────────────────────────────────────────── return contract ──
  return {
    viewRoot,
    setTitle(t) { title.textContent = t || "qwentize"; },
    setActive(id) {
      for (const a of railLinks) {
        const on = a.dataset.view === id;
        if (on) a.setAttribute("aria-current", "page");
        else a.removeAttribute("aria-current");
      }
    },
    // not part of the frozen contract, but handy + harmless for integration.
    destroy() { for (const off of cleanups.splice(0)) { try { off(); } catch {} } },
  };
}

// ───────────────────────────────────────────────────────────────────────────
// Endpoint switcher dropdown.
//   reads store.endpoints {name->url}, store.endpoint {name,base};
//   selecting sets store.set('endpoint', {name, base:url});
//   online/offline dot from store.health.status.
// ───────────────────────────────────────────────────────────────────────────
function buildEndpointSwitcher(ctx, track) {
  const { el, icon, store } = ctx;

  const dot = el("span.app-dot", { "aria-hidden": "true" });
  const nameLabel = el("span.app-endpoint__name", { text: "local" });

  const button = el("button.app-endpoint__btn", {
    type: "button",
    "aria-haspopup": "menu",
    "aria-expanded": "false",
    title: "Endpoint",
  },
    dot,
    nameLabel,
    icon("flow", { size: 14, class: "app-endpoint__caret" }),
  );

  const menu = el("div.app-menu.app-endpoint__menu", {
    role: "menu",
    "aria-label": "Endpoints",
    hidden: true,
  });

  const wrap = el("div.app-endpoint.app-pop", button, menu);

  const pop = popover(button, menu, wrap);
  track(pop.destroy);

  function renderMenu() {
    const endpoints = store.get("endpoints") || {};
    const current = store.get("endpoint") || {};
    const items = Object.entries(endpoints);
    menu.replaceChildren();
    if (!items.length) {
      menu.appendChild(el("div.app-menu__empty", { text: "No endpoints" }));
      return;
    }
    menu.appendChild(el("div.app-menu__head", { text: "Endpoint" }));
    for (const [name, base] of items) {
      const active = name === current.name;
      const item = el("button.app-menu__item", {
        type: "button",
        role: "menuitemradio",
        "aria-checked": active ? "true" : "false",
      },
        el("span.app-menu__item-main",
          el("span.app-menu__item-label", { text: name }),
          el("span.app-menu__item-sub.mono", { text: base || "same-origin" }),
        ),
        active ? icon("check", { size: 15, class: "app-menu__check" }) : null,
      );
      item.addEventListener("click", () => {
        store.set("endpoint", { name, base });
        pop.close(true);
      });
      menu.appendChild(item);
    }
  }
  pop.onOpen(renderMenu);

  track(store.subscribe("endpoint", (e) => {
    nameLabel.textContent = (e && e.name) || "local";
  }));
  track(store.subscribe("health", (h) => {
    const status = (h && h.status) || "unknown";
    const ok = status === "ok" || status === "loading" || status === "loaded";
    dot.classList.toggle("is-online", ok);
    dot.classList.toggle("is-offline", status === "down" || status === "error");
    dot.classList.toggle("is-unknown", status === "unknown");
    const word = ok ? "online" : (status === "unknown" ? "connecting" : "offline");
    dot.setAttribute("title", "Server " + word);
    button.title = "Endpoint — " + word;
  }));
  track(store.subscribe("endpoints", () => { if (pop.isOpen()) renderMenu(); }));

  return { node: wrap };
}

// ───────────────────────────────────────────────────────────────────────────
// Model chip + menu (populated lazily from api.models()).
// ───────────────────────────────────────────────────────────────────────────
function buildModelMenu(ctx, track) {
  const { el, icon, store, api, toast } = ctx;

  const label = el("span.app-model__label", { text: "—" });
  const button = el("button.app-model__btn", {
    type: "button",
    "aria-haspopup": "menu",
    "aria-expanded": "false",
    title: "Model",
  },
    icon("model", { size: 15, class: "app-model__icon" }),
    label,
    icon("flow", { size: 13, class: "app-model__caret" }),
  );

  const menu = el("div.app-menu.app-model__menu", {
    role: "menu",
    "aria-label": "Models",
    hidden: true,
  });

  const wrap = el("div.app-model.app-pop", button, menu);

  const pop = popover(button, menu, wrap);
  track(pop.destroy);

  function shortName(id) {
    if (!id) return "—";
    const parts = String(id).split(/[\\/]/);
    return parts[parts.length - 1] || id;
  }

  track(store.subscribe("model", (m) => {
    label.textContent = shortName(m);
    button.title = m ? "Model — " + m : "Model";
  }));

  async function renderMenu() {
    const current = store.get("model");
    menu.replaceChildren(
      el("div.app-menu__head", { text: "Model" }),
      el("div.app-menu__loading", { text: "Loading…" }),
    );
    let models = [];
    try {
      const res = await api.models();
      models = Array.isArray(res) ? res : [];
    } catch (e) {
      menu.replaceChildren(
        el("div.app-menu__head", { text: "Model" }),
        el("div.app-menu__empty.text-loss", { text: "Unavailable" }),
      );
      return;
    }
    if (!pop.isOpen()) return; // closed while awaiting
    menu.replaceChildren(el("div.app-menu__head", { text: "Model" }));
    if (!models.length) {
      menu.appendChild(el("div.app-menu__empty", { text: "No models" }));
      return;
    }
    for (const m of models) {
      const id = m && (m.id || m.name || m.model) || String(m);
      const active = id === current;
      const item = el("button.app-menu__item", {
        type: "button",
        role: "menuitemradio",
        "aria-checked": active ? "true" : "false",
      },
        el("span.app-menu__item-main",
          el("span.app-menu__item-label.mono", { text: shortName(id) }),
          (id !== shortName(id)) ? el("span.app-menu__item-sub.mono", { text: id }) : null,
        ),
        active ? icon("check", { size: 15, class: "app-menu__check" }) : null,
      );
      item.addEventListener("click", () => {
        store.set("model", id);
        try { toast && toast("Model · " + shortName(id), "gold"); } catch {}
        pop.close(true);
      });
      menu.appendChild(item);
    }
  }
  pop.onOpen(renderMenu);

  return { node: wrap };
}

// ───────────────────────────────────────────────────────────────────────────
// Dock fallback summary: endpoint + health dot, model, session spend + tok/s.
// Always rendered so the dock is useful even without economy.mountHud.
// ───────────────────────────────────────────────────────────────────────────
function buildDockFallback(ctx, track) {
  const { el, icon, store, fmt } = ctx;

  const epDot = el("span.app-dot", { "aria-hidden": "true" });
  const epName = el("span.app-summary__val", { text: "local" });
  const modelVal = el("span.app-summary__val.mono", { text: "—" });
  const spendVal = el("span.app-summary__metric-val.tnum", { text: fmt.usd(0) });
  const savedVal = el("span.app-summary__metric-val.tnum.text-jade", { text: fmt.usd(0) });
  const rateVal = el("span.app-summary__metric-val.tnum", { text: "—" });

  const row = (iconId, lab, valNode) =>
    el("div.app-summary__row",
      icon(iconId, { size: 14, class: "app-summary__row-icon" }),
      el("span.app-summary__label", { text: lab }),
      valNode);

  const metric = (lab, valNode, mod) =>
    el("div.app-summary__metric" + (mod ? "." + mod : ""),
      el("span.app-summary__metric-label", { text: lab }),
      valNode);

  const node = el("div.app-summary",
    row("health", "Endpoint", el("span.app-summary__ep", epDot, epName)),
    row("model", "Model", modelVal),
    el("div.app-summary__metrics",
      metric("Session spend", spendVal),
      metric("Saved", savedVal),
      metric("Throughput", rateVal),
    ),
    el("p.app-summary__note.text-faint", { text: "fire ahead · verify behind" }),
  );

  track(store.subscribe("endpoint", (e) => { epName.textContent = (e && e.name) || "local"; }));
  track(store.subscribe("model", (m) => {
    const parts = m ? String(m).split(/[\\/]/) : [];
    modelVal.textContent = parts.length ? parts[parts.length - 1] : "—";
    modelVal.title = m || "";
  }));
  track(store.subscribe("health", (h) => {
    const status = (h && h.status) || "unknown";
    const ok = status === "ok" || status === "loading" || status === "loaded";
    epDot.classList.toggle("is-online", ok);
    epDot.classList.toggle("is-offline", status === "down" || status === "error");
    epDot.classList.toggle("is-unknown", status === "unknown");
  }));
  track(store.subscribe("session", (s) => {
    s = s || {};
    spendVal.textContent = fmt.usd(s.costUsd || 0);
    savedVal.textContent = fmt.usd(s.savedUsd || 0);
    const v = s.tokPerSec;
    rateVal.textContent = (v == null || isNaN(v) || v <= 0) ? "—" : fmt.rate(v);
  }));

  return { node };
}

// ───────────────────────────────────────────────────────────────────────────
// popover(trigger, menu, root) — minimal accessible dropdown controller.
//   • toggles `menu.hidden` + aria-expanded on trigger
//   • dismiss on Escape (returns focus to trigger), outside click/focus
//   • arrow-key roving within menu items; Home/End
//   • onOpen(fn) callbacks fire just before showing
// Returns { open, close, toggle, isOpen, onOpen, destroy }.
// ───────────────────────────────────────────────────────────────────────────
function popover(trigger, menu, root) {
  let open = false;
  const openCbs = [];

  function items() {
    return Array.from(menu.querySelectorAll(
      'button.app-menu__item, [role="menuitem"], [role="menuitemradio"]'
    )).filter((n) => !n.disabled);
  }

  function focusItem(i) {
    const list = items();
    if (!list.length) return;
    const idx = ((i % list.length) + list.length) % list.length;
    list[idx].focus();
  }

  function doOpen() {
    if (open) return;
    for (const fn of openCbs) { try { fn(); } catch {} }
    open = true;
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    root.classList.add("is-open");
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("focusin", onOutside, true);
  }

  function doClose(refocus) {
    if (!open) return;
    open = false;
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    root.classList.remove("is-open");
    document.removeEventListener("pointerdown", onOutside, true);
    document.removeEventListener("focusin", onOutside, true);
    if (refocus) { try { trigger.focus(); } catch {} }
  }

  function onOutside(e) {
    if (!root.contains(e.target)) doClose(false);
  }

  function onTriggerClick(e) {
    e.preventDefault();
    open ? doClose(false) : doOpen();
  }

  function onKeydown(e) {
    if (e.key === "Escape") {
      if (open) { e.stopPropagation(); doClose(true); }
      return;
    }
    if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") && e.target === trigger) {
      e.preventDefault();
      doOpen();
      requestAnimationFrame(() => focusItem(0));
      return;
    }
    if (!open) return;
    const list = items();
    const cur = list.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); focusItem(cur < 0 ? 0 : cur + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); focusItem(cur < 0 ? list.length - 1 : cur - 1); }
    else if (e.key === "Home") { e.preventDefault(); focusItem(0); }
    else if (e.key === "End") { e.preventDefault(); focusItem(list.length - 1); }
    else if (e.key === "Tab") { doClose(false); }
  }

  trigger.addEventListener("click", onTriggerClick);
  root.addEventListener("keydown", onKeydown);

  return {
    open: doOpen,
    close: doClose,
    toggle: () => (open ? doClose(false) : doOpen()),
    isOpen: () => open,
    onOpen: (fn) => openCbs.push(fn),
    destroy() {
      trigger.removeEventListener("click", onTriggerClick);
      root.removeEventListener("keydown", onKeydown);
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("focusin", onOutside, true);
    },
  };
}
