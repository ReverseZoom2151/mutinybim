/** npm run example -- pipe-system-handoff --showcase */
import { defineScript, routes } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    saved_model: { type: "text", label: "Exact saved model ID", default: "showcase-demo", maxLength: 200 },
  },
  run(ctx, values) {
    for (const spec of [
      { systemId: "sys-dcw", diagramId: "view-plumb-riser-water", pipeIds: ["dcw-riser-s3"] },
      { systemId: "sys-san", diagramId: "view-plumb-iso", pipeIds: ["san-lav3-s4", "san-lav3-s5"] },
    ]) {
      ctx.report(spec.systemId, routes.reviewPipeSystemHandoff(ctx, {
        ...spec, modelId: values.saved_model, revision: ctx.model.revision,
      }));
    }
  },
});
