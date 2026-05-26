// views/train.js — PLACEHOLDER. Filled by its owning subagent.
export default {
  id: "train", title: "Studio", icon: "spark", nav: true, order: 8,
  async mount(root, ctx) {
    root.appendChild(ctx.el("section.v-train",
      ctx.el("div.v-train__placeholder.card",
        ctx.el("h2", { text: "Studio" }),
        ctx.el("p.text-muted", { text: "Coming online…" }))
    ));
  },
};
