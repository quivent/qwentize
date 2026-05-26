// composer.js — the chat composer (agent 8). A premium glassy input bar.
//
// mountComposer(el, ctx, { onSend, onStop, getBusy }) -> {
//   focus(), clear(), setBusy(bool), getValue(), setValue(str)
// }
//
// Features:
//  - auto-growing textarea (1 → ~8 rows, then scrolls), gold focus glow
//  - send button that morphs into a stop button while busy
//  - Enter = send, Shift+Enter = newline; send disabled when empty/whitespace
//  - live char + rough token (≈chars/4) readout
//  - params popover: temperature / max tokens / system prompt → ctx.store.prefs
//  - slash-command typeahead (/clear /system /model /temp /save /endpoint)
//  - disabled attachment stub with a "coming soon" tooltip
//
// Vanilla, no deps. DOM built via ctx.el; CSS scoped under .c-composer.

const MAX_ROWS = 8;

// Slash commands surfaced in the typeahead. `template` (if present) is inserted
// into the textarea; `param` (if present) opens the params popover focused on a
// control. Commands without either are emitted via onSend as a usable line so
// the chat view can interpret them.
const SLASH_COMMANDS = [
  { name: "clear", desc: "Clear the conversation", template: "/clear" },
  { name: "system", desc: "Edit the system prompt", param: "system" },
  { name: "model", desc: "Switch the active model", template: "/model " },
  { name: "temp", desc: "Set sampling temperature", param: "temperature" },
  { name: "save", desc: "Save this conversation", template: "/save" },
  { name: "endpoint", desc: "Switch the model endpoint", template: "/endpoint " },
];

function roughTokens(chars) {
  return Math.max(0, Math.ceil(chars / 4));
}

function readPrefs(ctx) {
  const p = (ctx.store && ctx.store.get("prefs")) || {};
  return {
    temperature: typeof p.temperature === "number" ? p.temperature : 0.7,
    maxTokens: typeof p.maxTokens === "number" ? p.maxTokens : 1024,
    system: typeof p.system === "string" ? p.system : "",
  };
}

function writePref(ctx, key, value) {
  if (!ctx.store) return;
  ctx.store.update("prefs", (prev) => ({ ...(prev || {}), [key]: value }));
}

export function mountComposer(el, ctx, { onSend, onStop, getBusy } = {}) {
  const motionOn = () => (ctx.motion ? ctx.motion.prefersMotion() : true);
  let busy = typeof getBusy === "function" ? !!getBusy() : false;
  const prefs = readPrefs(ctx);

  // ── textarea ────────────────────────────────────────────────────────────
  const ta = ctx.el("textarea.c-composer__input", {
    rows: 1,
    placeholder: "Speak to your model…",
    "aria-label": "Message to the model",
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-expanded": "false",
    autocomplete: "off",
    autocapitalize: "sentences",
    spellcheck: "true",
  });

  // ── live readout (chars + rough tokens) ──────────────────────────────────
  const charOut = ctx.el("span.c-composer__count-chars.tnum", { text: "0" });
  const tokOut = ctx.el("span.c-composer__count-tokens.tnum", { text: "0" });
  const readout = ctx.el(
    "div.c-composer__readout",
    { "aria-hidden": "true" },
    charOut,
    ctx.el("span.c-composer__count-sep", { text: "·" }),
    tokOut,
    ctx.el("span.c-composer__count-unit", { text: "tok" }),
  );

  // ── attachment stub (disabled, "coming soon") ────────────────────────────
  const attachBtn = ctx.el("button.c-composer__icon-btn.c-composer__attach", {
    type: "button",
    disabled: true,
    "aria-disabled": "true",
    "aria-label": "Attach a file (coming soon)",
    title: "Attachments — coming soon",
  }, ctx.icon("upload", { size: 18 }));
  const attachTip = ctx.el("span.c-composer__tip", { role: "tooltip", text: "Coming soon" });
  const attachWrap = ctx.el("div.c-composer__tip-wrap", attachBtn, attachTip);

  // ── params popover trigger ────────────────────────────────────────────────
  const gearBtn = ctx.el("button.c-composer__icon-btn.c-composer__gear", {
    type: "button",
    "aria-label": "Generation parameters",
    "aria-haspopup": "dialog",
    "aria-expanded": "false",
    title: "Parameters",
  }, ctx.icon("settings", { size: 18 }));

  // ── send / stop button (morphs) ───────────────────────────────────────────
  const sendIcon = ctx.icon("send", { size: 18 });
  const stopIcon = ctx.icon("stop", { size: 18 });
  const sendLabel = ctx.el("span.c-composer__send-label", { text: "Send" });
  const sendBtn = ctx.el("button.btn.btn--gold.c-composer__send", {
    type: "button",
    "aria-label": "Send message",
    on: { click: onSendClick },
  }, sendIcon, sendLabel);

  // ── slash-command typeahead popup ─────────────────────────────────────────
  const slashList = ctx.el("ul.c-composer__slash-list", { id: "slash-listbox", role: "listbox", "aria-label": "Slash commands" });
  const slashPop = ctx.el("div.c-composer__slash", {
    role: "dialog",
    "aria-label": "Commands",
    hidden: true,
  }, slashList);
  let slashItems = [];      // [{cmd, node}]
  let slashIndex = -1;
  let slashOpen = false;

  // ── params popover panel ──────────────────────────────────────────────────
  const tempVal = ctx.el("span.c-composer__field-val.tnum", { text: prefs.temperature.toFixed(2) });
  const tempInput = ctx.el("input.c-composer__slider", {
    type: "range", min: "0", max: "2", step: "0.05",
    value: String(prefs.temperature),
    "aria-label": "Temperature",
    on: {
      input: (e) => {
        const v = parseFloat(e.target.value);
        tempVal.textContent = v.toFixed(2);
        writePref(ctx, "temperature", v);
      },
    },
  });
  const tempField = ctx.el("label.c-composer__field",
    ctx.el("div.c-composer__field-head",
      ctx.el("span.c-composer__field-label", { text: "Temperature" }),
      tempVal,
    ),
    tempInput,
  );

  const maxInput = ctx.el("input.c-composer__number.tnum", {
    type: "number", min: "1", step: "1",
    value: String(prefs.maxTokens),
    "aria-label": "Maximum tokens",
    on: {
      change: (e) => {
        let v = parseInt(e.target.value, 10);
        if (!Number.isFinite(v) || v < 1) v = 1;
        e.target.value = String(v);
        writePref(ctx, "maxTokens", v);
      },
    },
  });
  const maxField = ctx.el("label.c-composer__field",
    ctx.el("div.c-composer__field-head",
      ctx.el("span.c-composer__field-label", { text: "Max tokens" }),
    ),
    maxInput,
  );

  const sysInput = ctx.el("textarea.c-composer__sys", {
    rows: 4,
    placeholder: "You are a precise, helpful assistant…",
    "aria-label": "System prompt",
    on: {
      input: (e) => writePref(ctx, "system", e.target.value),
    },
  });
  sysInput.value = prefs.system;
  const sysField = ctx.el("label.c-composer__field",
    ctx.el("div.c-composer__field-head",
      ctx.el("span.c-composer__field-label", { text: "System prompt" }),
    ),
    sysInput,
  );

  const paramsClose = ctx.el("button.c-composer__icon-btn.c-composer__params-close", {
    type: "button", "aria-label": "Close parameters",
    on: { click: () => closeParams(true) },
  }, ctx.icon("close", { size: 16 }));

  const paramsPanel = ctx.el("div.c-composer__params", {
    role: "dialog", "aria-label": "Generation parameters", "aria-modal": "false",
    hidden: true,
  },
    ctx.el("div.c-composer__params-head",
      ctx.el("span.c-composer__params-title", { text: "Parameters" }),
      paramsClose,
    ),
    tempField, maxField, sysField,
  );

  // ── assembly ──────────────────────────────────────────────────────────────
  const bar = ctx.el("div.c-composer__bar.glass",
    attachWrap,
    ctx.el("div.c-composer__field-wrap", ta, slashPop),
    ctx.el("div.c-composer__actions", readout, gearBtn, sendBtn),
  );
  const root = ctx.el("div.c-composer", bar, paramsPanel);
  el.appendChild(root);

  // ── behaviour ──────────────────────────────────────────────────────────────

  function autoGrow() {
    ta.style.height = "auto";
    const cs = getComputedStyle(ta);
    const line = parseFloat(cs.lineHeight) || 20;
    const padV = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const borderV = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    const max = line * MAX_ROWS + padV + borderV;
    const next = Math.min(ta.scrollHeight, max);
    ta.style.height = next + "px";
    ta.style.overflowY = ta.scrollHeight > max ? "auto" : "hidden";
  }

  function updateReadout() {
    const len = ta.value.length;
    charOut.textContent = String(len);
    tokOut.textContent = String(roughTokens(len));
  }

  function refreshSendState() {
    const hasText = ta.value.trim().length > 0;
    // In busy mode the button is always enabled (it's the Stop control).
    sendBtn.disabled = !busy && !hasText;
  }

  function applyBusy(next) {
    busy = !!next;
    if (busy) {
      sendBtn.classList.add("c-composer__send--stop");
      sendBtn.replaceChildren(stopIcon, ctx.el("span.c-composer__send-label", { text: "Stop" }));
      sendBtn.setAttribute("aria-label", "Stop generating");
    } else {
      sendBtn.classList.remove("c-composer__send--stop");
      sendBtn.replaceChildren(sendIcon, ctx.el("span.c-composer__send-label", { text: "Send" }));
      sendBtn.setAttribute("aria-label", "Send message");
    }
    refreshSendState();
  }

  function fireSend() {
    const v = ta.value.trim();
    if (!v) return;
    if (typeof onSend === "function") onSend(v);
    ta.value = "";
    autoGrow();
    updateReadout();
    refreshSendState();
  }

  function onSendClick() {
    if (busy) {
      if (typeof onStop === "function") onStop();
      return;
    }
    fireSend();
  }

  // ── params popover ──────────────────────────────────────────────────────────
  let paramsOpen = false;
  function openParams(focusKey) {
    if (paramsOpen) {
      if (focusKey) focusParam(focusKey);
      return;
    }
    paramsOpen = true;
    paramsPanel.hidden = false;
    gearBtn.setAttribute("aria-expanded", "true");
    if (motionOn() && ctx.motion && ctx.motion.spring) {
      ctx.motion.spring(paramsPanel,
        [{ opacity: 0, transform: "translateY(8px) scale(0.98)" }, { opacity: 1, transform: "none" }],
        { duration: 200 });
    }
    document.addEventListener("pointerdown", onDocPointer, true);
    if (focusKey) focusParam(focusKey);
    else tempInput.focus();
  }
  function focusParam(key) {
    if (key === "temperature") tempInput.focus();
    else if (key === "maxTokens") maxInput.focus();
    else if (key === "system") sysInput.focus();
  }
  function closeParams(returnFocus) {
    if (!paramsOpen) return;
    paramsOpen = false;
    paramsPanel.hidden = true;
    gearBtn.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onDocPointer, true);
    if (returnFocus) gearBtn.focus();
  }
  function onDocPointer(e) {
    if (!paramsPanel.contains(e.target) && !gearBtn.contains(e.target)) closeParams(false);
  }
  gearBtn.addEventListener("click", () => (paramsOpen ? closeParams(true) : openParams()));
  paramsPanel.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.stopPropagation(); closeParams(true); }
  });

  // ── slash typeahead ──────────────────────────────────────────────────────────
  function slashQuery() {
    const v = ta.value;
    if (v[0] !== "/") return null;
    // only while the first token is being typed (no space yet)
    if (/\s/.test(v)) return null;
    return v.slice(1).toLowerCase();
  }

  function renderSlash(q) {
    const matches = SLASH_COMMANDS.filter((c) => c.name.startsWith(q));
    slashList.replaceChildren();
    slashItems = [];
    if (!matches.length) { closeSlash(); return; }
    matches.forEach((cmd, i) => {
      const node = ctx.el("li.c-composer__slash-item", {
        role: "option",
        id: "slash-opt-" + cmd.name,
        "aria-selected": "false",
        on: {
          mousedown: (e) => { e.preventDefault(); pickSlash(i); },
          mousemove: () => setSlashIndex(i),
        },
      },
        ctx.el("span.c-composer__slash-name", { text: "/" + cmd.name }),
        ctx.el("span.c-composer__slash-desc", { text: cmd.desc }),
      );
      slashList.appendChild(node);
      slashItems.push({ cmd, node });
    });
    openSlash();
    setSlashIndex(0);
  }

  function openSlash() {
    if (slashOpen) return;
    slashOpen = true;
    slashPop.hidden = false;
    ta.setAttribute("aria-expanded", "true");
    ta.setAttribute("aria-controls", "slash-listbox");
  }
  function closeSlash() {
    if (!slashOpen) return;
    slashOpen = false;
    slashPop.hidden = true;
    slashIndex = -1;
    ta.removeAttribute("aria-activedescendant");
    ta.setAttribute("aria-expanded", "false");
  }
  function setSlashIndex(i) {
    slashIndex = i;
    slashItems.forEach(({ node }, j) => {
      const on = j === i;
      node.classList.toggle("is-active", on);
      node.setAttribute("aria-selected", on ? "true" : "false");
      if (on) {
        ta.setAttribute("aria-activedescendant", node.id);
        if (node.scrollIntoView) node.scrollIntoView({ block: "nearest" });
      }
    });
  }
  function pickSlash(i) {
    const entry = slashItems[i];
    if (!entry) return;
    const { cmd } = entry;
    closeSlash();
    if (cmd.param) {
      // map to a param control
      ta.value = "";
      autoGrow();
      updateReadout();
      refreshSendState();
      openParams(cmd.param === "temperature" ? "temperature" : cmd.param === "system" ? "system" : null);
      return;
    }
    // insert a usable template the chat view can act on
    ta.value = cmd.template != null ? cmd.template : "/" + cmd.name + " ";
    autoGrow();
    updateReadout();
    refreshSendState();
    ta.focus();
  }

  function maybeSlash() {
    const q = slashQuery();
    if (q == null) { closeSlash(); return; }
    renderSlash(q);
  }

  // ── input wiring ──────────────────────────────────────────────────────────────
  ta.addEventListener("input", () => {
    autoGrow();
    updateReadout();
    refreshSendState();
    maybeSlash();
  });

  ta.addEventListener("keydown", (e) => {
    // slash navigation takes priority while the popup is open
    if (slashOpen) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((slashIndex + 1) % slashItems.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex((slashIndex - 1 + slashItems.length) % slashItems.length);
        return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        pickSlash(slashIndex >= 0 ? slashIndex : 0);
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        pickSlash(slashIndex >= 0 ? slashIndex : 0);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeSlash();
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!busy) fireSend();
    }
  });

  ta.addEventListener("blur", () => {
    // delay so a mousedown pick can run first
    setTimeout(() => { if (!slashList.matches(":hover")) closeSlash(); }, 120);
  });

  // initial state
  updateReadout();
  applyBusy(busy);
  autoGrow();

  return {
    focus() { ta.focus(); },
    clear() { ta.value = ""; autoGrow(); updateReadout(); refreshSendState(); closeSlash(); },
    setBusy(b) { applyBusy(b); },
    getValue() { return ta.value; },
    setValue(s) { ta.value = s == null ? "" : String(s); autoGrow(); updateReadout(); refreshSendState(); },
  };
}
