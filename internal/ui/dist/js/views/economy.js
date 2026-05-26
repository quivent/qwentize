// views/economy.js — PLACEHOLDER. Filled by its owning subagent.
export default {
  id: "economy", title: "Mint", icon: "coin", nav: true, order: 2,
  async mount(root, ctx) {
    root.appendChild(ctx.el("section.v-economy",
      ctx.el("div.v-economy__placeholder.card",
        ctx.el("h2", { text: "Mint" }),
        ctx.el("p.text-muted", { text: "Coming online…" }))
    ));
  },
};
