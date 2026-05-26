// views/chat.js — "Atrium": the crown-jewel chat sanctuary of qwentize.
//
// A calm, premium, multi-conversation chat that replaces the default
// llama.cpp / Qwen web UI. Molten gold over obsidian (theme "Aurum").
//
// Owns ONLY this file + css/chat.css. Composes:
//   - mountComposer(el, ctx, {onSend, onStop, getBusy})   (components/composer.js)
//   - messageEl(msg, ctx) -> node with .update(text), opt .setMeta(usage)  (components/message.js)
//   - mountAbundance(el, ctx, opts)                        (visuals/abundance.js, guarded)
//   - crest / wordmark                                     (visuals/crest.js, guarded)
//
// Contract (DESIGN_SYSTEM.md §5): default export shape preserved.
// Session-usage contract: on assistant turn COMPLETE, dispatch a `qz:usage`
// CustomEvent — services owns store.session; we never write it.

import { mountComposer } from "../components/composer.js";
import { messageEl } from "../components/message.js";

// ── helpers ────────────────────────────────────────────────────────────────

function uid() {
  return "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function nowMs() { return Date.now(); }

// Rough completion-token estimate when the server omits usage. ~4 chars/token
// is a serviceable heuristic for English; honest enough for a fallback readout.
function estimateTokens(text) {
  if (!text) return 0;
  return Math.max(1, Math.round(text.length / 4));
}

// Derive a short, clean title from the first user message.
function titleFromText(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  if (!t) return "New chat";
  const cut = t.length > 42 ? t.slice(0, 41).replace(/\s+\S*$/, "") + "…" : t;
  return cut || "New chat";
}

// Wealth / compute-framed opening prompts for the empty state.
// Opening prompts, bipartitioned by tone: "money" (gold — compute economy /
// wealth) and "art" (cyan — vision / video models). Gold cluster first.
const SUGGESTIONS = [
  { tone: "money", icon: "coin", title: "Draft an investment thesis", prompt: "Draft a concise investment thesis for a company compounding intelligence as a durable moat. Cover the asset, the yield, and the risk." },
  { tone: "money", icon: "bolt", title: "MTP speculative decoding, for a CFO", prompt: "Explain MTP (multi-token prediction) speculative decoding like I'm a CFO: where the compute savings come from, what 'accepted tokens' mean, and how it lowers cost per token." },
  { tone: "money", icon: "spark", title: "A wealth-mindset morning brief", prompt: "Write me a short, grounded wealth-mindset morning brief: one principle on compounding, one on patience, and one concrete action for today." },
  { tone: "art", icon: "gpu", title: "Plan a video-diffusion training run", prompt: "Help me plan a training run for a text-to-video diffusion model: dataset sourcing and captioning, base architecture and latent compression, compute budget in GPU-hours, the loss/sampler choices, and the evaluation that proves each checkpoint is actually improving." },
  { tone: "art", icon: "sparkles", title: "Envision a generative art series", prompt: "Be my art director. Conceive a cohesive generative digital-art series: name its visual language, palette, and motion, then define the rule system and conditioning a model would follow to produce twelve distinct-but-related pieces." },
  { tone: "art", icon: "eye", title: "Art-direct a neural film", prompt: "Art-direct a one-minute neural-rendered film: the concept and mood, a shot-by-shot sequence, the look (lighting, lens, color grade), and the exact prompts and conditioning I'd feed a video model to realize each shot." },
];

// Default "house" persona used when the user hasn't set their own system prompt
// (editable any time in the composer's system field). Pairs artistic vision with
// market-fit judgment for digital-art and vision/video model work.
const DEFAULT_SYSTEM = [
  "You are the resident creative director of qwentize — a visionary for digital art, generative imagery, and vision/video models who pairs bold aesthetic taste with sharp market-fit instinct.",
  "Hold two lenses at once. Artistic vision: composition, palette, motion, mood, references, and a distinct point of view — push for work that is original and emotionally resonant, never generic. Market fit: who it's for, where it lives, what makes it desirable and defensible, and how taste compounds into a durable moat and real yield.",
  "When asked for ideas, give a clear creative direction and the concrete, technical next step — prompts, conditioning, model/training choices, distribution. Be specific and opinionated, name the trade-offs, and treat compute as capital and attention as the scarce asset.",
].join(" ");

// ── view ─────────────────────────────────────────────────────────────────────

export default {
  id: "chat",
  title: "Atrium",
  icon: "chat",
  nav: true,
  order: 0,

  async mount(root, ctx) {
    const { el, icon, store, api, toast, fmt, motion } = ctx;
    const cleanups = [];
    const motionOn = (() => { try { return motion?.prefersMotion?.() !== false; } catch { return true; } })();

    // ── conversation state ────────────────────────────────────────────────
    let conversations = normalizeConversations(store.get("conversations"));
    let activeId = store.get("activeConversationId");
    if (!conversations.length) {
      const c = newConversation();
      conversations = [c];
      activeId = c.id;
      persist();
    } else if (!conversations.some((c) => c.id === activeId)) {
      activeId = conversations[0].id;
      store.set("activeConversationId", activeId);
    }

    function newConversation() {
      return { id: uid(), title: "New chat", messages: [], createdAt: nowMs() };
    }
    function normalizeConversations(list) {
      if (!Array.isArray(list)) return [];
      return list
        .filter((c) => c && typeof c === "object")
        .map((c) => ({
          id: c.id || uid(),
          title: c.title || "New chat",
          messages: Array.isArray(c.messages) ? c.messages : [],
          createdAt: c.createdAt || nowMs(),
        }));
    }
    function active() { return conversations.find((c) => c.id === activeId) || conversations[0]; }
    function persist() {
      store.set("conversations", conversations);
      store.set("activeConversationId", activeId);
      // Keep the canonical "messages" mirror in sync for any listeners.
      try { store.set("messages", active()?.messages || []); } catch {}
    }

    // ── runtime / streaming state ─────────────────────────────────────────
    let busy = false;
    let abort = null;
    let suppressAutoScroll = false; // true when user scrolled up mid-stream

    // ── DOM scaffold ──────────────────────────────────────────────────────
    const sidebar = el("aside.v-chat__rail", { aria: { label: "Conversations" } });
    const convList = el("div.v-chat__convs", { role: "list" });
    const newBtn = el("button.btn.btn--ghost.v-chat__new", {
      type: "button",
      aria: { label: "New chat" },
      on: { click: () => createChat() },
    }, icon("plus", { size: 16 }), el("span", { text: "New chat" }));
    sidebar.append(
      el("div.v-chat__rail-head",
        el("span.v-chat__rail-title", { text: "Conversations" }),
      ),
      newBtn,
      convList,
    );

    const scroller = el("div.v-chat__scroll", { tabindex: "0", role: "region", aria: { label: "Conversation" } });
    const thread = el("div.v-chat__thread", { role: "log", "aria-live": "polite", "aria-relevant": "additions text" });
    const empty = el("div.v-chat__empty", { hidden: true });
    scroller.append(empty, thread);

    const jumpPill = el("button.v-chat__jump", {
      type: "button",
      hidden: true,
      aria: { label: "Jump to latest" },
      on: { click: () => scrollToBottom(true) },
    }, el("span", { text: "↓ jump to latest" }));

    const composerHost = el("div.v-chat__composer");

    const conversationCol = el("div.v-chat__main",
      scroller,
      jumpPill,
      composerHost,
    );

    const offline = el("div.v-chat__offline", { hidden: true, role: "alert" });

    const view = el("section.v-chat", sidebar, conversationCol, offline);
    root.appendChild(view);

    // ── empty state (welcome + suggestions + abundance field) ─────────────
    let abundanceHandle = null;
    function buildEmpty() {
      empty.replaceChildren();
      const fxLayer = el("div.v-chat__empty-fx", { aria: { hidden: "true" } });
      const crestNode = buildCrest();
      const hero = el("div.v-chat__hero",
        crestNode,
        el("h1.v-chat__hero-title", { text: "The Atrium" }),
        el("p.v-chat__hero-sub.text-muted", {
          text: "A serene place to think with your model. Tokens are currency; attention is the dividend.",
        }),
      );
      const grid = el("div.v-chat__suggest", { role: "list" });
      for (const s of SUGGESTIONS) {
        const card = el("button.v-chat__suggest-card.card", {
          type: "button",
          role: "listitem",
          class: "v-chat__suggest-card--" + (s.tone || "money"),
          on: { click: () => { if (!busy) send(s.prompt); } },
        },
          el("span.v-chat__suggest-icon", icon(s.icon, { size: 18 })),
          el("span.v-chat__suggest-title", { text: s.title }),
          el("span.v-chat__suggest-prompt.text-faint", { text: s.prompt }),
        );
        grid.appendChild(card);
      }
      empty.append(fxLayer, hero, grid);

      // Mount the abundance field behind the hero (guarded — optional visual).
      try {
        if (abundanceHandle && typeof abundanceHandle.destroy === "function") abundanceHandle.destroy();
        else if (typeof abundanceHandle === "function") abundanceHandle();
      } catch {}
      abundanceHandle = null;
      try {
        import("../visuals/abundance.js")
          .then((m) => {
            if (empty.hidden || !empty.isConnected) return;
            if (typeof m.mountAbundance === "function") {
              abundanceHandle = m.mountAbundance(fxLayer, ctx, { density: 0.5, hue: "gold" });
            }
          })
          .catch(() => {});
      } catch {}
    }

    function buildCrest() {
      const holder = el("div.v-chat__crest");
      try {
        import("../visuals/crest.js")
          .then((m) => {
            try {
              if (typeof m.crest === "function") holder.appendChild(m.crest({ size: 64 }));
              if (typeof m.wordmark === "function") holder.appendChild(m.wordmark({}));
            } catch {}
          })
          .catch(() => {});
      } catch {}
      return holder;
    }

    function teardownEmptyFx() {
      try {
        if (abundanceHandle && typeof abundanceHandle.destroy === "function") abundanceHandle.destroy();
        else if (typeof abundanceHandle === "function") abundanceHandle();
      } catch {}
      abundanceHandle = null;
    }

    // ── conversation list rendering ───────────────────────────────────────
    function renderConvList() {
      convList.replaceChildren();
      for (const c of conversations) {
        const isActive = c.id === activeId;
        const label = el("button.v-chat__conv-label", {
          type: "button",
          title: c.title,
          on: { click: () => switchTo(c.id) },
        }, el("span.v-chat__conv-title", { text: c.title || "New chat" }));

        const renameBtn = el("button.v-chat__conv-act", {
          type: "button",
          aria: { label: "Rename conversation" },
          title: "Rename",
          on: { click: (e) => { e.stopPropagation(); renameChat(c.id); } },
        }, icon("settings", { size: 14 }));

        const delBtn = el("button.v-chat__conv-act", {
          type: "button",
          aria: { label: "Delete conversation" },
          title: "Delete",
          on: { click: (e) => { e.stopPropagation(); deleteChat(c.id); } },
        }, icon("close", { size: 14 }));

        const row = el("div.v-chat__conv" + (isActive ? ".is-active" : ""), {
          role: "listitem",
          aria: { current: isActive ? "true" : "false" },
        }, label, el("div.v-chat__conv-acts", renameBtn, delBtn));
        convList.appendChild(row);
      }
    }

    function createChat() {
      if (busy) stopStream();
      const c = newConversation();
      conversations.unshift(c);
      activeId = c.id;
      persist();
      renderConvList();
      renderThread();
      focusComposer();
    }

    function switchTo(id) {
      if (id === activeId) return;
      if (busy) stopStream();
      activeId = id;
      store.set("activeConversationId", activeId);
      try { store.set("messages", active()?.messages || []); } catch {}
      renderConvList();
      renderThread();
    }

    function renameChat(id) {
      const c = conversations.find((x) => x.id === id);
      if (!c) return;
      const next = window.prompt("Rename conversation", c.title || "");
      if (next == null) return;
      c.title = next.trim() || c.title;
      persist();
      renderConvList();
    }

    function deleteChat(id) {
      const idx = conversations.findIndex((x) => x.id === id);
      if (idx < 0) return;
      const wasActive = id === activeId;
      if (wasActive && busy) stopStream();
      conversations.splice(idx, 1);
      if (!conversations.length) {
        const c = newConversation();
        conversations = [c];
        activeId = c.id;
      } else if (wasActive) {
        activeId = conversations[Math.max(0, idx - 1)].id;
      }
      persist();
      renderConvList();
      renderThread();
      toast("Conversation deleted", "info");
    }

    // ── thread rendering ──────────────────────────────────────────────────
    function renderThread() {
      thread.replaceChildren();
      const msgs = active()?.messages || [];
      if (!msgs.length) {
        empty.hidden = false;
        thread.hidden = true;
        buildEmpty();
        return;
      }
      teardownEmptyFx();
      empty.hidden = true;
      thread.hidden = false;
      for (let i = 0; i < msgs.length; i++) {
        thread.appendChild(buildTurn(msgs[i], i));
      }
      scrollToBottom(false);
    }

    // A "turn" = a message node + a per-turn action bar (copy / regenerate).
    function buildTurn(msg, index) {
      const node = messageEl(msg, ctx);
      const turn = el("div.v-chat__turn.v-chat__turn--" + (msg.role || "assistant"));
      turn.appendChild(node);

      const actions = el("div.v-chat__actions");
      const copyBtn = el("button.v-chat__act", {
        type: "button",
        aria: { label: "Copy message" },
        title: "Copy",
        on: { click: () => copyText(msg.content || "") },
      }, icon("copy", { size: 15 }));
      actions.appendChild(copyBtn);

      // Regenerate only on the LAST assistant turn.
      const msgs = active()?.messages || [];
      const isLastAssistant = msg.role === "assistant" && index === msgs.length - 1;
      if (isLastAssistant) {
        const regenBtn = el("button.v-chat__act", {
          type: "button",
          aria: { label: "Regenerate response" },
          title: "Regenerate",
          on: { click: () => { if (!busy) regenerate(); } },
        }, icon("refresh", { size: 15 }));
        actions.appendChild(regenBtn);
      }
      turn.appendChild(actions);

      // Attach the streaming node so we can .update() it live.
      turn._msgNode = node;
      return turn;
    }

    async function copyText(text) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = el("textarea", { style: { position: "fixed", opacity: "0" } });
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        toast("Copied", "jade");
      } catch {
        toast("Copy failed", "loss");
      }
    }

    // ── scrolling / jump pill ─────────────────────────────────────────────
    function atBottom(slack = 80) {
      return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= slack;
    }
    function scrollToBottom(smooth) {
      suppressAutoScroll = false;
      jumpPill.hidden = true;
      const behavior = smooth && motionOn ? "smooth" : "auto";
      try { scroller.scrollTo({ top: scroller.scrollHeight, behavior }); }
      catch { scroller.scrollTop = scroller.scrollHeight; }
    }
    cleanups.push(addListener(scroller, "scroll", () => {
      if (busy && !atBottom()) { suppressAutoScroll = true; jumpPill.hidden = false; }
      else if (atBottom()) { suppressAutoScroll = false; jumpPill.hidden = true; }
    }));

    function addListener(node, ev, fn, opts) {
      node.addEventListener(ev, fn, opts);
      return () => node.removeEventListener(ev, fn, opts);
    }

    // ── send / stream ─────────────────────────────────────────────────────
    async function send(text) {
      const content = String(text || "").trim();
      if (!content || busy) return;
      const convo = active();
      const wasEmpty = convo.messages.length === 0;

      convo.messages.push({ role: "user", content });
      if (wasEmpty || !convo.title || convo.title === "New chat") {
        convo.title = titleFromText(content);
      }
      // Render user turn.
      empty.hidden = true;
      thread.hidden = false;
      teardownEmptyFx();
      thread.appendChild(buildTurn(convo.messages[convo.messages.length - 1], convo.messages.length - 1));
      persist();
      renderConvList();
      scrollToBottom(true);

      await runCompletion(convo);
    }

    async function regenerate() {
      const convo = active();
      // Drop trailing assistant message(s) so we re-answer the last user turn.
      while (convo.messages.length && convo.messages[convo.messages.length - 1].role === "assistant") {
        convo.messages.pop();
      }
      if (!convo.messages.length) { persist(); renderThread(); return; }
      persist();
      renderThread();
      await runCompletion(convo);
    }

    async function runCompletion(convo) {
      busy = true;
      updateComposerBusy();
      abort = new AbortController();

      // Append a live assistant turn.
      const assistantMsg = { role: "assistant", content: "" };
      const turn = buildTurn(assistantMsg, convo.messages.length); // index past end during stream
      turn.classList.add("is-streaming");
      thread.appendChild(turn);
      const liveNode = turn._msgNode;
      if (!suppressAutoScroll) scrollToBottom(true);

      const model = store.get("model") || undefined;
      const prefs = store.get("prefs") || {};
      const temperature = typeof prefs.temperature === "number" ? prefs.temperature : 0.7;
      const max_tokens = typeof prefs.maxTokens === "number" ? prefs.maxTokens : undefined;

      const sysText = (typeof prefs.system === "string" && prefs.system.trim()) ? prefs.system.trim() : DEFAULT_SYSTEM;
      const messages = convo.messages.map((m) => ({ role: m.role, content: m.content }));
      if (sysText && messages[0]?.role !== "system") messages.unshift({ role: "system", content: sysText });
      const started = nowMs();
      let acc = "";

      try {
        const { text, usage } = await api.chatStream(
          { messages, model, temperature, max_tokens, signal: abort.signal },
          (delta) => {
            acc += delta;
            try { liveNode.update(acc); } catch {}
            if (!suppressAutoScroll && atBottom(160)) scrollToBottom(false);
          },
        );

        const finalText = text || acc;
        assistantMsg.content = finalText;
        try { liveNode.update(finalText); } catch {}

        const elapsedSec = Math.max(0.001, (nowMs() - started) / 1000);
        const completionTok = usage?.completion_tokens != null
          ? usage.completion_tokens
          : estimateTokens(finalText);
        const tokPerSec = completionTok / elapsedSec;

        // Attach a per-turn usage readout if the component supports it.
        try { if (typeof liveNode.setMeta === "function") liveNode.setMeta(usage || { completion_tokens: completionTok, _estimated: true }); } catch {}

        // SESSION-USAGE CONTRACT: announce; services owns store.session.
        try {
          window.dispatchEvent(new CustomEvent("qz:usage", {
            detail: { usage: usage || null, tokPerSec, model: model || store.get("model") || "" },
          }));
        } catch {}

        convo.messages.push(assistantMsg);
        persist();
        finishTurn(turn);
        clearOffline();
      } catch (e) {
        finishTurn(turn);
        if (e && e.name === "AbortError") {
          // Stopped by the user: keep whatever streamed.
          if (acc) {
            assistantMsg.content = acc;
            convo.messages.push(assistantMsg);
            persist();
          } else {
            turn.remove();
          }
        } else {
          turn.remove();
          handleError(e);
        }
      } finally {
        busy = false;
        abort = null;
        updateComposerBusy();
        // Re-render so action bars (regenerate on the new last turn) are correct.
        renderThread();
      }
    }

    function finishTurn(turn) {
      turn.classList.remove("is-streaming");
    }

    function stopStream() {
      if (abort) { try { abort.abort(); } catch {} }
    }

    function handleError(e) {
      const offlineLike = e && (e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504);
      const msg = (e && e.message) ? e.message : "Request failed";
      toast(msg, "loss");
      if (offlineLike) showOffline(msg);
    }

    // ── offline state ─────────────────────────────────────────────────────
    function showOffline(msg) {
      offline.replaceChildren(
        el("div.v-chat__offline-inner.card",
          el("span.v-chat__offline-icon", icon("warn", { size: 20 })),
          el("div.v-chat__offline-text",
            el("strong.text-loss", { text: "Model offline" }),
            el("p.text-muted", { text: msg || "The model server is not responding." }),
            el("p.text-faint.mono", { text: "run  qwentize serve" }),
          ),
          el("button.btn.btn--gold", {
            type: "button",
            on: { click: () => retryConnection() },
          }, el("span", { text: "Retry" })),
        ),
      );
      offline.hidden = false;
    }
    function clearOffline() { offline.hidden = true; }
    async function retryConnection() {
      try {
        const h = await api.health();
        if (h && h.status && h.status !== "down") {
          store.set("health", h);
          clearOffline();
          toast("Connection restored", "jade");
        } else {
          toast("Still offline — run qwentize serve", "loss");
        }
      } catch (e) {
        toast((e && e.message) || "Still offline", "loss");
      }
    }

    // React to health changes from services.
    cleanups.push(store.subscribe("health", (h) => {
      if (h && h.status && h.status !== "down" && h.status !== "unknown") clearOffline();
    }));

    // ── composer ──────────────────────────────────────────────────────────
    let composerApi = null;
    function focusComposer() { try { composerApi?.focus?.(); } catch {} }
    function updateComposerBusy() {
      // Composer reads via getBusy(); also reflect on host for CSS.
      view.classList.toggle("is-busy", busy);
    }
    composerApi = mountComposer(composerHost, ctx, {
      onSend: (text) => send(text),
      onStop: () => stopStream(),
      getBusy: () => busy,
    });

    // React to model/endpoint changes (topbar drives them).
    cleanups.push(store.subscribe("model", () => { /* used at send-time; nothing to redraw */ }));
    cleanups.push(store.subscribe("endpoint", () => {
      // New endpoint → clear any stale offline banner and let next send probe it.
      clearOffline();
    }));

    // ── initial paint ─────────────────────────────────────────────────────
    renderConvList();
    renderThread();
    focusComposer();

    // ── cleanup ───────────────────────────────────────────────────────────
    return () => {
      stopStream();
      teardownEmptyFx();
      for (const fn of cleanups) { try { fn(); } catch {} }
    };
  },
};
