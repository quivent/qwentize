// message.js — PLACEHOLDER (agent 9). Message bubble + per-message cost/actions.
import { renderMarkdown } from "../core/markdown.js";
export function messageEl(msg, ctx) {
  const wrap = ctx.el("div.c-msg.c-msg--" + (msg.role || "assistant"));
  wrap.appendChild(ctx.el("div.c-msg__role", { text: msg.role || "assistant" }));
  const body = ctx.el("div.c-msg__body");
  body.appendChild(renderMarkdown(msg.content || ""));
  wrap.appendChild(body);
  wrap.update = (text) => { body.replaceChildren(renderMarkdown(text)); };
  return wrap;
}
