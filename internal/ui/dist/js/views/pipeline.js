// views/pipeline.js — PLACEHOLDER. Filled by its owning subagent.
export default {
  id: "pipeline", title: "Pipeline", icon: "flow", nav: true, order: 6,
  async mount(root, ctx) {
    root.appendChild(ctx.el("section.v-pipeline",
      ctx.el("div.v-pipeline__placeholder.card",
        ctx.el("h2", { text: "Pipeline" }),
        ctx.el("p.text-muted", { text: "Coming online…" }))
    ));
  },
};
