// views/ledger.js — PLACEHOLDER. Filled by its owning subagent.
export default {
  id: "ledger", title: "Ledger", icon: "ledger", nav: true, order: 4,
  async mount(root, ctx) {
    root.appendChild(ctx.el("section.v-ledger",
      ctx.el("div.v-ledger__placeholder.card",
        ctx.el("h2", { text: "Ledger" }),
        ctx.el("p.text-muted", { text: "Coming online…" }))
    ));
  },
};
