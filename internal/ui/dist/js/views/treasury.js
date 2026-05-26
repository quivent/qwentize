// views/treasury.js — PLACEHOLDER. Filled by its owning subagent.
export default {
  id: "treasury", title: "Treasury", icon: "vault", nav: true, order: 3,
  async mount(root, ctx) {
    root.appendChild(ctx.el("section.v-treasury",
      ctx.el("div.v-treasury__placeholder.card",
        ctx.el("h2", { text: "Treasury" }),
        ctx.el("p.text-muted", { text: "Coming online…" }))
    ));
  },
};
