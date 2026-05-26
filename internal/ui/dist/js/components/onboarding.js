// onboarding.js — first-run guided tour (integration / agent 25).
//
// A tasteful, gold-lit welcome the FIRST time qwentize ui loads. Four steps
// introduce the product, the rail/views, the compute-economy idea, and the ⌘K
// palette. Skippable; a "don't show again" choice persists to store.prefs
// (prefs.onboarded). Shows only when prefs.onboarded is not already true.
//
// Accessibility: role="dialog" aria-modal, labelled by its title; full focus
// trap; Esc closes; focus restored to wherever it was; reduced-motion safe (the
// CSS gates all animation). Tokens only; scoped under .c-onboarding.
//
// Public API: startOnboarding(ctx) -> cleanup fn | undefined. main.js calls it
// once near the end of boot, guarded.

const PREF_KEY = "prefs";

function isMacLike() {
  try {
    return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || "");
  } catch {
    return false;
  }
}

// The tour content. icon ids are from assets/icons.svg (canonical list).
function steps() {
  const cmdK = isMacLike() ? "⌘K" : "Ctrl K";
  return [
    {
      icon: "crown",
      eyebrow: "Welcome",
      title: "qwentize",
      body:
        "The private terminal for appreciating intelligence — molten gold over " +
        "obsidian. Calm, precise, and entirely yours. This replaces the default " +
        "chat UI with something that treats your model like an asset.",
    },
    {
      icon: "chat",
      eyebrow: "The views",
      title: "One rail, many rooms",
      body:
        "The left rail moves you between rooms: the Atrium to think with your model, " +
        "the Treasury of model assets, the Mint and Ledger for the economy, the " +
        "Quiver for speculative decoding, and the Engine room for live vitals.",
    },
    {
      icon: "coin",
      eyebrow: "The idea",
      title: "Tokens are currency",
      body:
        "Wealth is compute. A faster decoder is a higher yield: MTP speculative " +
        "decoding fires draft tokens ahead and verifies behind — every accepted " +
        "draft is a token you didn’t pay full compute for. That saving is your yield.",
    },
    {
      icon: "search",
      eyebrow: "Move fast",
      title: "The command palette",
      body:
        "Press " + cmdK + " anywhere to jump to any view, switch model or endpoint, " +
        "start a new chat, or toggle the theme. It is the quickest way around.",
      kbd: cmdK,
    },
  ];
}

export function startOnboarding(ctx) {
  if (!ctx || !ctx.store || !ctx.el) return undefined;
  const { el, icon, store } = ctx;

  // Only on first load. prefs.onboarded gates it; persisted by the store.
  let prefs = {};
  try { prefs = store.get(PREF_KEY) || {}; } catch { prefs = {}; }
  if (prefs && prefs.onboarded) return undefined;

  const TOUR = steps();
  let idx = 0;
  let dismissed = false;
  const lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;

  // ── persistence ──────────────────────────────────────────────────────────
  function persistOnboarded() {
    try {
      if (typeof store.update === "function") {
        store.update(PREF_KEY, (prev) => ({ ...(prev || {}), onboarded: true }));
      } else {
        const cur = store.get(PREF_KEY) || {};
        store.set(PREF_KEY, { ...cur, onboarded: true });
      }
    } catch { /* non-fatal — worst case the tour shows again next load */ }
  }

  // ── DOM scaffold ───────────────────────────────────────────────────────────
  const titleId = "c-onboarding-title";
  const bodyId = "c-onboarding-body";

  const eyebrow = el("span.c-onboarding__eyebrow");
  const iconWrap = el("div.c-onboarding__icon", { aria: { hidden: "true" } });
  const title = el("h2#" + titleId + ".c-onboarding__title");
  const body = el("p#" + bodyId + ".c-onboarding__body");
  const kbdHint = el("div.c-onboarding__kbd-wrap", { hidden: true });

  const dots = el("div.c-onboarding__dots", { aria: { hidden: "true" } });
  const dotNodes = TOUR.map(() => el("span.c-onboarding__dot"));
  for (const d of dotNodes) dots.appendChild(d);

  const skipBtn = el("button.btn.btn--ghost.c-onboarding__skip", {
    type: "button",
    text: "Skip",
    aria: { label: "Skip the tour" },
  });
  const backBtn = el("button.btn.btn--ghost.c-onboarding__back", {
    type: "button",
    text: "Back",
  });
  const nextBtn = el("button.btn.btn--gold.c-onboarding__next", { type: "button" },
    el("span.c-onboarding__next-label", { text: "Next" }));

  const dontShow = el("input.c-onboarding__dontshow-box", {
    type: "checkbox",
    id: "c-onboarding-dontshow",
  });
  dontShow.checked = true; // first run: default to not nagging again
  const dontShowLabel = el("label.c-onboarding__dontshow", { for: "c-onboarding-dontshow" },
    dontShow,
    el("span", { text: "Don’t show this again" }),
  );

  const closeBtn = el("button.c-onboarding__close", {
    type: "button",
    aria: { label: "Close the tour" },
  }, icon("close", { size: 18 }));

  const card = el("div.c-onboarding__card.card", {
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": titleId,
    "aria-describedby": bodyId,
  },
    closeBtn,
    el("div.c-onboarding__head", iconWrap, eyebrow),
    title,
    body,
    kbdHint,
    el("div.c-onboarding__foot",
      dontShowLabel,
      el("div.c-onboarding__nav", dots, backBtn, skipBtn, nextBtn),
    ),
  );

  const scrim = el("div.c-onboarding__scrim", { aria: { hidden: "true" } });
  const overlay = el("div.c-onboarding", { role: "presentation" }, scrim, card);

  // ── rendering ──────────────────────────────────────────────────────────────
  function renderStep() {
    const s = TOUR[idx];
    iconWrap.replaceChildren(icon(s.icon, { size: 24 }));
    eyebrow.textContent = s.eyebrow;
    title.textContent = s.title;
    body.textContent = s.body;

    if (s.kbd) {
      kbdHint.hidden = false;
      kbdHint.replaceChildren(el("kbd.c-onboarding__kbd", { text: s.kbd }));
    } else {
      kbdHint.hidden = true;
      kbdHint.replaceChildren();
    }

    dotNodes.forEach((d, i) => d.classList.toggle("is-active", i === idx));

    backBtn.disabled = idx === 0;
    const last = idx === TOUR.length - 1;
    nextBtn.querySelector(".c-onboarding__next-label").textContent = last ? "Enter qwentize" : "Next";
    skipBtn.hidden = last; // on the last step the primary action finishes
  }

  function next() {
    if (idx < TOUR.length - 1) { idx += 1; renderStep(); return; }
    finish(true);
  }
  function back() {
    if (idx > 0) { idx -= 1; renderStep(); }
  }

  // ── close / finish ───────────────────────────────────────────────────────
  function teardown() {
    if (dismissed) return;
    dismissed = true;
    document.removeEventListener("keydown", onKeydown, true);
    if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    if (lastFocused && document.contains(lastFocused)) {
      try { lastFocused.focus(); } catch { /* ignore */ }
    }
  }
  // finish: completed/clicked-through OR skipped — both persist if the box is
  // checked. (On first run the box defaults to checked.)
  function finish(completed) {
    if (completed || dontShow.checked) persistOnboarded();
    teardown();
  }

  // ── focus trap ─────────────────────────────────────────────────────────────
  function focusables() {
    return Array.from(card.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'
    )).filter((n) => n.offsetParent !== null || n === document.activeElement);
  }
  function onKeydown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
      return;
    }
    if (e.key === "Tab") {
      const items = focusables();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const activeIn = card.contains(document.activeElement);
      if (e.shiftKey) {
        if (!activeIn || document.activeElement === first) { e.preventDefault(); last.focus(); }
      } else {
        if (!activeIn || document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
      return;
    }
    if (e.key === "ArrowRight") { e.preventDefault(); next(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); back(); }
  }

  // ── wire ─────────────────────────────────────────────────────────────────
  nextBtn.addEventListener("click", next);
  backBtn.addEventListener("click", back);
  skipBtn.addEventListener("click", () => finish(false));
  closeBtn.addEventListener("click", () => finish(false));
  scrim.addEventListener("click", () => finish(false));
  document.addEventListener("keydown", onKeydown, true);

  // ── mount ──────────────────────────────────────────────────────────────────
  renderStep();
  (document.body || document.documentElement).appendChild(overlay);
  // mark in for the CSS reveal, then move focus inside the trap.
  requestAnimationFrame(() => {
    overlay.classList.add("is-in");
    try { nextBtn.focus(); } catch { /* ignore */ }
  });

  return teardown;
}

export default { startOnboarding };
