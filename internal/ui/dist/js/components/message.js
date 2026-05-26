// message.js — Aurum chat message rows (agent 9).
//
// One message = one row. Roles render distinctly:
//   user      → right-aligned, gold-tinted glass bubble.
//   assistant → left-aligned obsidian card with a small wealth crest/avatar.
//   system    → centered muted pill, collapsed + expandable.
//
// Content is ALWAYS rendered via renderMarkdown (XSS-safe, never innerHTML of
// model text). Streaming uses `.update(text)` which replaces body children with
// a fresh markdown render (replaceChildren — efficient, no innerHTML).
//
// Hover/focus actions emit bubbling CustomEvents on the row so the chat view can
// react, while Copy also writes the clipboard itself (with a textarea fallback):
//   msg:copy        detail:{ role, content }
//   msg:regenerate  detail:{ role, content }   (assistant only)
//   msg:edit        detail:{ role, content }   (user only)
//
// Footer (subtle, tabular) shows tokens + cost (and tok/s for assistant). Cost is
// computed from store.pricing. Synthetic/estimated values are marked subtly.
//
// Public API (consumed by views/chat.js):
//   messageEl(msg, ctx) -> HTMLElement with .update(text) and .setMeta(usage)
//   typingIndicator(ctx) -> HTMLElement (gold "thinking" shimmer)

import { renderMarkdown } from "../core/markdown.js";
import { store } from "../core/store.js";

// crest avatar is optional — import guarded so a missing/failed module never
// breaks a message row (we fall back to a 'model' icon).
let _crest = null;
try {
  const mod = await import("../visuals/crest.js");
  _crest = (mod && (mod.crest || (mod.default && mod.default.crest))) || null;
} catch (_e) {
  _crest = null;
}

const ROLE_LABEL = { user: "You", assistant: "qwentize", system: "System" };

// Compute the USD cost of a usage object from the store's pricing table.
// Returns { cost, hasPricing } where hasPricing is false when both rates are 0
// (so the UI can mark the cost as synthetic/unpriced honestly).
function costOf(usage) {
  const pricing = (store.get && store.get("pricing")) || {};
  const inRate = Number(pricing.inUsdPerMTok) || 0;
  const outRate = Number(pricing.outUsdPerMTok) || 0;
  const promptTok = Number(usage && usage.prompt_tokens) || 0;
  const completionTok = Number(usage && usage.completion_tokens) || 0;
  const cost = (completionTok / 1e6) * outRate + (promptTok / 1e6) * inRate;
  return { cost, hasPricing: inRate > 0 || outRate > 0 };
}

// Clipboard write with a textarea fallback for non-secure / older contexts.
function writeClipboard(text) {
  const t = String(text == null ? "" : text);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(t).then(() => true, () => fallbackCopy(t));
    }
  } catch (_e) { /* fall through */ }
  return Promise.resolve(fallbackCopy(t));
}

function fallbackCopy(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand && document.execCommand("copy");
    document.body.removeChild(ta);
    return !!ok;
  } catch (_e) {
    return false;
  }
}

/**
 * messageEl(msg, ctx) — build one message row.
 * msg = { role:'user'|'assistant'|'system', content, usage? }
 * Returns an HTMLElement augmented with:
 *   .update(text)    — re-render body markdown (streaming; cheap, replaceChildren)
 *   .setMeta(usage)  — set/refresh the per-message footer (tokens + cost)
 */
export function messageEl(msg, ctx) {
  const { el, icon, fmt, motion, toast } = ctx;
  const role = msg && (msg.role === "user" || msg.role === "system") ? msg.role : "assistant";
  const isUser = role === "user";
  const isAssistant = role === "assistant";
  const isSystem = role === "system";

  // ── Root row ───────────────────────────────────────────────────────────
  const row = el("article.c-msg.c-msg--" + role, {
    aria: { label: (ROLE_LABEL[role] || role) + " message" },
  });
  row.setAttribute("role", isSystem ? "note" : "group");
  row.dataset.role = role;

  // ── Avatar / crest (assistant only) ──────────────────────────────────────
  if (isAssistant) {
    const avatar = el("div.c-msg__avatar", { aria: { hidden: "true" } });
    let mark = null;
    if (_crest) {
      try { mark = _crest({ size: 26, shimmer: true, title: "qwentize" }); } catch (_e) { mark = null; }
    }
    avatar.appendChild(mark || icon("model", { size: 18 }));
    row.appendChild(avatar);
  }

  // ── Bubble (header + body + footer live inside) ──────────────────────────
  const bubble = el("div.c-msg__bubble");

  // System rows are a collapsible centered pill: header toggles the body.
  let body;
  if (isSystem) {
    const expanded = { v: false };
    const head = el("button.c-msg__sys-head", {
      type: "button",
      aria: { expanded: "false", label: "System message — expand" },
    },
      icon("info", { size: 14 }),
      el("span.c-msg__sys-label", { text: "System" }),
      icon("arrow", { size: 14, class: "c-msg__sys-caret" }),
    );
    body = el("div.c-msg__body.md", { hidden: true });
    body.appendChild(renderMarkdown((msg && msg.content) || ""));
    head.addEventListener("click", () => {
      expanded.v = !expanded.v;
      body.hidden = !expanded.v;
      head.setAttribute("aria-expanded", expanded.v ? "true" : "false");
      head.setAttribute("aria-label", expanded.v ? "System message — collapse" : "System message — expand");
      row.classList.toggle("is-open", expanded.v);
    });
    bubble.appendChild(head);
    bubble.appendChild(body);
  } else {
    // Meta header: role name (+ tiny role accent).
    const head = el("div.c-msg__head", { aria: { hidden: "true" } },
      el("span.c-msg__author", { text: ROLE_LABEL[role] || role }),
    );
    bubble.appendChild(head);

    body = el("div.c-msg__body.md");
    body.appendChild(renderMarkdown((msg && msg.content) || ""));
    bubble.appendChild(body);
  }

  // ── Footer (tokens + cost) — created lazily by setMeta ───────────────────
  let footer = null;

  function buildFooter(usage) {
    const f = el("div.c-msg__meta", {
      aria: { label: "Usage and cost" },
    });
    f.setAttribute("role", "group");

    const completionTok = Number(usage && usage.completion_tokens);
    const promptTok = Number(usage && usage.prompt_tokens);
    const tokPerSec = Number(usage && (usage.tokPerSec != null ? usage.tokPerSec : usage.tok_per_sec));
    const estimated = !!(usage && usage._estimated);
    const { cost, hasPricing } = costOf(usage);

    // tokens — prefer completion, then prompt; render the one(s) we have.
    if (Number.isFinite(completionTok) && completionTok > 0) {
      f.appendChild(metaStat(el, icon, "spark", fmt.num(completionTok) + " out", "tokens out", estimated));
    }
    if (Number.isFinite(promptTok) && promptTok > 0) {
      f.appendChild(metaStat(el, icon, "layers", fmt.num(promptTok) + " in", "tokens in", false));
    }

    // cost — coin glyph + USD. Mark synthetic if pricing is unset or estimated.
    if (Number.isFinite(cost)) {
      const synthetic = !hasPricing || estimated;
      const costStat = metaStat(el, icon, "coin", fmt.usd(cost), "cost", synthetic);
      costStat.classList.add("c-msg__meta-cost");
      f.appendChild(costStat);
    }

    // tok/s — assistant only, when present.
    if (isAssistant && Number.isFinite(tokPerSec) && tokPerSec > 0) {
      f.appendChild(metaStat(el, icon, "bolt", fmt.rate(tokPerSec), "decode speed", estimated));
    }

    return f;
  }

  // ── Hover/focus action bar (inside the row) ──────────────────────────────
  const detail = () => ({ role, content: row._content });
  function emit(name) {
    try { row.dispatchEvent(new CustomEvent(name, { bubbles: true, detail: detail() })); } catch (_e) { /* ignore */ }
  }

  const actions = el("div.c-msg__acts", { role: "group", aria: { label: "Message actions" } });

  const copyBtn = el("button.c-msg__act", {
    type: "button",
    aria: { label: "Copy message" },
    title: "Copy",
    on: {
      click: () => {
        emit("msg:copy");
        Promise.resolve(writeClipboard(row._content)).then((ok) => {
          if (toast) toast(ok ? "Copied" : "Copy failed", ok ? "jade" : "loss");
        });
      },
    },
  }, icon("copy", { size: 15 }));
  actions.appendChild(copyBtn);

  if (isAssistant) {
    actions.appendChild(el("button.c-msg__act", {
      type: "button",
      aria: { label: "Regenerate response" },
      title: "Regenerate",
      on: { click: () => emit("msg:regenerate") },
    }, icon("refresh", { size: 15 })));
  }
  if (isUser) {
    actions.appendChild(el("button.c-msg__act", {
      type: "button",
      aria: { label: "Edit message" },
      title: "Edit",
      on: { click: () => emit("msg:edit") },
    }, icon("settings", { size: 15 })));
  }

  // The action bar lives at the foot of the bubble for every role (system rows
  // reveal it only while expanded — see message.css).
  bubble.appendChild(actions);

  row.appendChild(bubble);

  // ── Public surface ───────────────────────────────────────────────────────
  row._content = (msg && msg.content) || "";

  row.update = (text) => {
    row._content = text == null ? "" : String(text);
    body.replaceChildren(renderMarkdown(row._content));
  };

  row.setMeta = (usage) => {
    const next = buildFooter(usage || {});
    if (footer) {
      footer.replaceWith(next);
    } else {
      // footer sits after the body, before the action bar.
      bubble.insertBefore(next, actions);
    }
    footer = next;
  };

  // If usage shipped with the message, render the footer immediately.
  if (msg && msg.usage) {
    try { row.setMeta(msg.usage); } catch (_e) { /* ignore */ }
  }

  // Smooth enter (gated by reduced-motion inside motion.enter).
  try { if (motion && typeof motion.enter === "function") motion.enter(row); } catch (_e) { /* ignore */ }

  return row;
}

// One footer stat: glyph + tabular value. `synthetic` adds a subtle marker +
// a clarifying title so estimated/unpriced figures are honest.
function metaStat(el, icon, glyph, value, label, synthetic) {
  const stat = el("span.c-msg__stat" + (synthetic ? ".is-synthetic" : ""), {
    title: synthetic ? label + " (estimated)" : label,
    aria: { label: synthetic ? value + " " + label + ", estimated" : value + " " + label },
  });
  stat.appendChild(icon(glyph, { size: 13, class: "c-msg__stat-icon" }));
  stat.appendChild(el("span.c-msg__stat-val", { text: value }));
  if (synthetic) stat.appendChild(el("span.c-msg__stat-mark", { text: "~", aria: { hidden: "true" } }));
  return stat;
}

/**
 * typingIndicator(ctx) — a tasteful gold "thinking" shimmer the chat shows while
 * an assistant turn has no text yet. Three molten-gold dots that pulse in
 * sequence (motion-gated; static dots when reduced-motion is on). aria-live so
 * assistive tech announces that a response is being prepared.
 */
export function typingIndicator(ctx) {
  const { el, motion } = ctx;
  const reduced = motion && typeof motion.prefersMotion === "function" ? !motion.prefersMotion() : false;

  const wrap = el("div.c-msg.c-msg--assistant.c-msg--typing", {
    aria: { live: "polite", label: "Generating response" },
  });
  wrap.setAttribute("role", "status");

  const avatar = el("div.c-msg__avatar", { aria: { hidden: "true" } });
  let mark = null;
  if (_crest) {
    try { mark = _crest({ size: 26, shimmer: true, title: "qwentize" }); } catch (_e) { mark = null; }
  }
  avatar.appendChild(mark || el("span.c-msg__avatar-dot"));
  wrap.appendChild(avatar);

  const bubble = el("div.c-msg__bubble.c-msg__bubble--typing");
  const dots = el("div.c-msg__dots" + (reduced ? ".is-static" : ""), { aria: { hidden: "true" } },
    el("span.c-msg__dot"),
    el("span.c-msg__dot"),
    el("span.c-msg__dot"),
  );
  bubble.appendChild(dots);
  bubble.appendChild(el("span.c-msg__sr", { text: "Thinking…" }));
  wrap.appendChild(bubble);

  try { if (motion && typeof motion.enter === "function") motion.enter(wrap); } catch (_e) { /* ignore */ }
  return wrap;
}

export default { messageEl, typingIndicator };
