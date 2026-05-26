// palette.js — Aurum command palette (agent 11). ⌘K / Ctrl-K fuzzy launcher.
//
// A glassy, gold-rimmed command palette: the launcher of an expensive tool.
// Opens on Cmd/Ctrl+K and on the custom window event `qz:palette` (dispatched
// by the topbar trigger). Sources: every nav view ("Go to …"), plus first-class
// actions (new chat, theme, endpoint, model, save transcript, docs). Fuzzy
// subsequence matching with match-char highlighting, full keyboard control,
// ARIA combobox/listbox semantics, a focus trap, Esc/click-outside to close,
// and focus restoration on close.
//
// Mounted by main.js: mountPalette(root, ctx) where root is #palette-root.
// Returns a cleanup fn. Owns ONLY this file + css/palette.css.

import { navItems } from "../registry.js";

// ── Fuzzy subsequence matcher ───────────────────────────────────────────────
// Returns { matched, score, hits } where hits is the set of matched indices in
// the haystack (for highlighting). Higher score = better. Rewards: contiguous
// runs, matches at word starts, and an early first match.
function fuzzy(query, text) {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return { matched: true, score: 0, hits: [] };

  const hits = [];
  let qi = 0;
  let score = 0;
  let run = 0;
  let prevIdx = -2;
  let firstIdx = -1;

  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      hits.push(ti);
      if (firstIdx < 0) firstIdx = ti;
      // contiguous match bonus, growing with run length
      if (ti === prevIdx + 1) { run++; score += 6 + run * 2; }
      else { run = 0; score += 2; }
      // word-boundary bonus (start, or after space / dash / slash)
      const prevCh = ti > 0 ? t[ti - 1] : " ";
      if (ti === 0 || prevCh === " " || prevCh === "-" || prevCh === "/" || prevCh === "·") score += 8;
      prevIdx = ti;
      qi++;
    }
  }
  if (qi < q.length) return { matched: false, score: -Infinity, hits: [] };

  // earliness bonus (prefer matches near the front) + brevity bonus
  score += Math.max(0, 12 - firstIdx);
  score += Math.max(0, 8 - (t.length - q.length) * 0.05);
  return { matched: true, score, hits };
}

export function mountPalette(root, ctx) {
  const { el, icon, store, api, toast } = ctx;
  const motionOn = () => (ctx.motion && typeof ctx.motion.prefersMotion === "function" ? ctx.motion.prefersMotion() : true);

  let open = false;
  let lastFocused = null;       // element to restore focus to on close
  let commands = [];            // current command list (rebuilt each open)
  let filtered = [];            // filtered+sorted view of `commands`
  let active = 0;               // index into `filtered`
  let modelsCache = null;       // lazily-loaded [{id}]
  let idSeq = 0;

  // ── DOM scaffold (built once, reused) ──────────────────────────────────────
  const input = el("input.c-palette__input", {
    type: "text",
    role: "combobox",
    autocomplete: "off",
    autocorrect: "off",
    autocapitalize: "off",
    spellcheck: "false",
    placeholder: "Search commands, views, models…",
    "aria-expanded": "true",
    "aria-controls": "c-palette-list",
    "aria-autocomplete": "list",
    "aria-label": "Command palette",
  });

  const list = el("ul#c-palette-list.c-palette__list", { role: "listbox", "aria-label": "Commands" });

  const empty = el("div.c-palette__empty", { hidden: true }, "No matching commands.");

  const footer = el("div.c-palette__footer", { "aria-hidden": "true" },
    hint("↑↓", "navigate"),
    hint("↵", "select"),
    hint("esc", "close"),
  );

  const inputWrap = el("div.c-palette__field",
    icon("search", { size: 18, class: "c-palette__search" }),
    input,
  );

  const panel = el("div.c-palette__panel", { role: "presentation" },
    inputWrap,
    list,
    empty,
    footer,
  );

  const backdrop = el("div.c-palette", { hidden: true, "aria-hidden": "true" },
    el("div.c-palette__scrim", { "aria-hidden": "true" }),
    el("div.c-palette__center", { role: "presentation" }, panel),
  );

  root.appendChild(backdrop);

  function hint(keys, label) {
    return el("span.c-palette__hint",
      el("kbd.c-palette__kbd", { text: keys }),
      el("span.c-palette__hintlabel", { text: label }),
    );
  }

  // ── Command sources ─────────────────────────────────────────────────────────
  // A command: { id, title, hint?, icon, group, run(), keywords? }. run() may
  // return a "submenu" (array of commands) to drill into instead of closing.
  function buildCommands() {
    const cmds = [];

    // Navigation — every nav view.
    for (const n of navItems()) {
      cmds.push({
        title: "Go to " + n.title,
        keywords: n.id,
        icon: n.icon,
        group: "Navigate",
        run: () => { ctx.navigate(n.id); return true; },
      });
    }

    // First-class actions.
    cmds.push({
      title: "New chat",
      keywords: "conversation reset clear",
      icon: "plus",
      group: "Actions",
      run: () => {
        try {
          store.set("activeConversationId", null);
          store.set("messages", []);
        } catch (_) { /* store hardened elsewhere */ }
        ctx.navigate("chat");
        return true;
      },
    });

    cmds.push({
      title: "Toggle theme",
      hint: () => (store.get("theme") === "platinum" ? "Aurum" : "Platinum"),
      keywords: "aurum platinum gold dark light appearance",
      icon: "sparkles",
      group: "Actions",
      run: () => {
        const next = store.get("theme") === "platinum" ? "aurum" : "platinum";
        store.set("theme", next);
        toast("Theme: " + (next === "aurum" ? "Aurum" : "Platinum"), "gold");
        return true;
      },
    });

    cmds.push({
      title: "Switch endpoint",
      hint: () => {
        const ep = store.get("endpoint");
        return ep && ep.name ? ep.name : "—";
      },
      submenu: true,
      keywords: "server host base url backend",
      icon: "branch",
      group: "Actions",
      run: () => buildEndpointMenu(),
    });

    cmds.push({
      title: "Pick model",
      hint: () => store.get("model") || "—",
      submenu: true,
      keywords: "weights checkpoint llm select",
      icon: "model",
      group: "Actions",
      run: () => buildModelMenu(),
    });

    cmds.push({
      title: "Save transcript",
      keywords: "export download conversation chat log",
      icon: "download",
      group: "Actions",
      run: () => {
        const hasChat = (store.get("messages") || []).length > 0;
        if (!hasChat) { toast("No conversation to save yet.", "info"); return true; }
        window.dispatchEvent(new CustomEvent("qz:save-transcript"));
        return true;
      },
    });

    cmds.push({
      title: "Open docs",
      keywords: "help documentation guide readme",
      icon: "info",
      group: "Actions",
      run: () => {
        toast("Docs live in the README for now.", "info");
        return true;
      },
    });

    return cmds;
  }

  // Endpoint submenu — one command per configured endpoint.
  function buildEndpointMenu() {
    const eps = store.get("endpoints") || {};
    const current = store.get("endpoint") || {};
    const entries = Object.entries(eps);
    if (!entries.length) { toast("No endpoints configured.", "info"); return true; }
    return entries.map(([name, base]) => ({
      title: name,
      hint: base || "same-origin",
      icon: "branch",
      group: "Endpoints",
      selected: name === current.name,
      run: () => {
        store.set("endpoint", { name, base });
        toast("Endpoint → " + name, "gold");
        return true;
      },
    }));
  }

  // Model submenu — lazily loaded from the API; cached for the session.
  async function buildModelMenu() {
    let models = modelsCache;
    if (!models) {
      try {
        setLoading(true);
        models = await api.models();
        modelsCache = models;
      } catch (err) {
        toast("Couldn't load models: " + (err && err.message ? err.message : "request failed"), "loss");
        return true; // close
      } finally {
        setLoading(false);
      }
    }
    const current = store.get("model");
    const ids = (models || []).map((m) => (typeof m === "string" ? m : m && m.id)).filter(Boolean);
    if (!ids.length) { toast("No models available.", "info"); return true; }
    return ids.map((id) => ({
      title: id,
      icon: "model",
      group: "Models",
      selected: id === current,
      run: () => {
        store.set("model", id);
        toast("Model → " + id, "gold");
        return true;
      },
    }));
  }

  function setLoading(on) {
    inputWrap.classList.toggle("is-loading", !!on);
    input.setAttribute("aria-busy", on ? "true" : "false");
  }

  // ── Rendering ────────────────────────────────────────────────────────────────
  function render() {
    const q = input.value.trim();

    // Score + filter.
    if (!q) {
      filtered = commands.map((c) => ({ cmd: c, hits: [] }));
    } else {
      const scored = [];
      for (const c of commands) {
        const r = fuzzy(q, c.title);
        // Allow matching on keywords too, but only the title is highlighted.
        const kw = c.keywords ? fuzzy(q, c.keywords) : { matched: false, score: -Infinity, hits: [] };
        if (r.matched || kw.matched) {
          scored.push({ cmd: c, hits: r.matched ? r.hits : [], score: Math.max(r.score, kw.score - 4) });
        }
      }
      scored.sort((a, b) => b.score - a.score);
      filtered = scored;
    }

    if (active >= filtered.length) active = Math.max(0, filtered.length - 1);
    if (active < 0) active = 0;

    list.replaceChildren();
    empty.hidden = filtered.length > 0;
    list.hidden = filtered.length === 0;

    let lastGroup = null;
    filtered.forEach((entry, i) => {
      const c = entry.cmd;
      if (c.group && c.group !== lastGroup) {
        lastGroup = c.group;
        list.appendChild(el("li.c-palette__group", { role: "presentation", "aria-hidden": "true", text: c.group }));
      }
      const optId = "c-palette-opt-" + (idSeq++);
      const isActive = i === active;
      const item = el("li.c-palette__item", {
        id: optId,
        role: "option",
        "aria-selected": isActive ? "true" : "false",
        class: isActive ? "is-active" : "",
        dataset: { idx: String(i) },
      },
        el("span.c-palette__icon", icon(c.icon || "spark", { size: 18 })),
        el("span.c-palette__label", ...highlight(c.title, entry.hits)),
        c.submenu ? el("span.c-palette__chev", { "aria-hidden": "true", text: "→" }) : null,
        resolveHint(c) ? el("span.c-palette__meta", { text: resolveHint(c) }) : null,
      );
      item.addEventListener("click", () => { active = i; runActive(); });
      item.addEventListener("pointermove", () => {
        if (active !== i) { active = i; syncActive(); }
      });
      list.appendChild(item);
    });

    syncActive(true);
  }

  function resolveHint(c) {
    if (typeof c.hint === "function") { try { return c.hint(); } catch { return null; } }
    return c.hint || null;
  }

  // Split a label into matched / unmatched spans for highlighting.
  function highlight(text, hits) {
    if (!hits || !hits.length) return [text];
    const set = new Set(hits);
    const out = [];
    let buf = "";
    let bufMatch = false;
    const flush = () => {
      if (!buf) return;
      out.push(bufMatch ? el("mark.c-palette__mark", { text: buf }) : document.createTextNode(buf));
      buf = "";
    };
    for (let i = 0; i < text.length; i++) {
      const m = set.has(i);
      if (m !== bufMatch) { flush(); bufMatch = m; }
      buf += text[i];
    }
    flush();
    return out;
  }

  // Update aria-activedescendant + the active highlight, and scroll into view.
  function syncActive(skipScroll) {
    const items = list.querySelectorAll(".c-palette__item");
    items.forEach((node) => {
      const i = Number(node.dataset.idx);
      const on = i === active;
      node.classList.toggle("is-active", on);
      node.setAttribute("aria-selected", on ? "true" : "false");
      if (on) {
        input.setAttribute("aria-activedescendant", node.id);
        if (!skipScroll) node.scrollIntoView({ block: "nearest" });
      }
    });
    if (!items.length) input.removeAttribute("aria-activedescendant");
  }

  function move(delta) {
    if (!filtered.length) return;
    active = (active + delta + filtered.length) % filtered.length;
    syncActive();
  }

  // Run the active command. Submenu commands replace the list and stay open;
  // terminal commands close the palette.
  function runActive() {
    const entry = filtered[active];
    if (!entry) return;
    const c = entry.cmd;
    let result;
    try { result = c.run(); } catch (err) {
      toast("Action failed: " + (err && err.message ? err.message : "error"), "loss");
      close();
      return;
    }
    handleResult(result);
  }

  function handleResult(result) {
    // A submenu may be returned synchronously (array) or as a Promise.
    if (result && typeof result.then === "function") {
      result.then(handleResult).catch(() => close());
      return;
    }
    if (Array.isArray(result)) {
      commands = result;
      input.value = "";
      active = 0;
      render();
      input.focus();
      return;
    }
    // truthy / undefined → close (terminal action)
    close();
  }

  // ── Open / close ──────────────────────────────────────────────────────────────
  function openPalette() {
    if (open) { input.focus(); input.select(); return; }
    open = true;
    lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    commands = buildCommands();
    input.value = "";
    active = 0;
    backdrop.hidden = false;
    backdrop.removeAttribute("aria-hidden");
    input.setAttribute("aria-expanded", "true");
    render();

    document.addEventListener("keydown", onKeydown, true);
    document.addEventListener("pointerdown", onPointerDown, true);

    // Animate in (instant under reduced-motion).
    if (motionOn()) {
      backdrop.classList.remove("is-out");
      // force reflow so the transition runs from the start state
      void backdrop.offsetWidth;
      backdrop.classList.add("is-in");
    } else {
      backdrop.classList.add("is-in");
    }
    // Defer focus so the modal is painted first.
    requestAnimationFrame(() => input.focus());
  }

  function close() {
    if (!open) return;
    open = false;
    document.removeEventListener("keydown", onKeydown, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    setLoading(false);

    const finish = () => {
      backdrop.hidden = true;
      backdrop.setAttribute("aria-hidden", "true");
      backdrop.classList.remove("is-out");
    };
    backdrop.classList.remove("is-in");
    if (motionOn()) {
      backdrop.classList.add("is-out");
      let done = false;
      const onEnd = (e) => {
        if (e.target !== panel && e.target !== backdrop) return;
        if (done) return; done = true;
        panel.removeEventListener("transitionend", onEnd);
        finish();
      };
      panel.addEventListener("transitionend", onEnd);
      // Fallback in case transitionend doesn't fire.
      setTimeout(() => { if (!done) { done = true; panel.removeEventListener("transitionend", onEnd); finish(); } }, 320);
    } else {
      finish();
    }

    // Restore focus to wherever it was before opening.
    const target = lastFocused;
    lastFocused = null;
    if (target && document.contains(target)) { try { target.focus(); } catch { /* ignore */ } }
  }

  function toggle() { if (open) close(); else openPalette(); }

  // ── Event handlers ───────────────────────────────────────────────────────────
  function onKeydown(e) {
    if (!open) return;
    switch (e.key) {
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        close();
        break;
      case "ArrowDown":
        e.preventDefault();
        move(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        move(-1);
        break;
      case "Enter":
        e.preventDefault();
        runActive();
        break;
      case "Home":
        if (filtered.length) { e.preventDefault(); active = 0; syncActive(); }
        break;
      case "End":
        if (filtered.length) { e.preventDefault(); active = filtered.length - 1; syncActive(); }
        break;
      case "Tab":
        // Focus trap: only the input is tabbable, so keep focus on it.
        e.preventDefault();
        input.focus();
        break;
      default:
        break;
    }
  }

  function onPointerDown(e) {
    if (!open) return;
    if (!panel.contains(e.target)) {
      e.preventDefault();
      close();
    }
  }

  input.addEventListener("input", () => { active = 0; render(); });

  // ── Global triggers ──────────────────────────────────────────────────────────
  function onGlobalKey(e) {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === "k" || e.key === "K")) {
      e.preventDefault();
      toggle();
    }
  }
  function onPaletteEvent() { openPalette(); }

  window.addEventListener("keydown", onGlobalKey);
  window.addEventListener("qz:palette", onPaletteEvent);

  // ── Cleanup ──────────────────────────────────────────────────────────────────
  return function cleanup() {
    window.removeEventListener("keydown", onGlobalKey);
    window.removeEventListener("qz:palette", onPaletteEvent);
    document.removeEventListener("keydown", onKeydown, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
  };
}
