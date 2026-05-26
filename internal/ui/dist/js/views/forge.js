// views/forge.js — PLACEHOLDER. Filled by its owning subagent.
export default {
  id: "forge", title: "Forge", icon: "anvil", nav: true, order: 7,
  async mount(root, ctx) {
    root.appendChild(ctx.el("section.v-forge",
      ctx.el("div.v-forge__placeholder.card",
        ctx.el("h2", { text: "Forge" }),
        ctx.el("p.text-muted", { text: "Coming online…" }))
    ));
  },
};
