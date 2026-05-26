// views/spec.js — PLACEHOLDER. Filled by its owning subagent.
export default {
  id: "spec", title: "Quiver", icon: "arrow", nav: true, order: 1,
  async mount(root, ctx) {
    root.appendChild(ctx.el("section.v-spec",
      ctx.el("div.v-spec__placeholder.card",
        ctx.el("h2", { text: "Quiver" }),
        ctx.el("p.text-muted", { text: "Coming online…" }))
    ));
  },
};
