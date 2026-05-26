// views/metrics.js — PLACEHOLDER. Filled by its owning subagent.
export default {
  id: "metrics", title: "Engine", icon: "gauge", nav: true, order: 5,
  async mount(root, ctx) {
    root.appendChild(ctx.el("section.v-metrics",
      ctx.el("div.v-metrics__placeholder.card",
        ctx.el("h2", { text: "Engine" }),
        ctx.el("p.text-muted", { text: "Coming online…" }))
    ));
  },
};
