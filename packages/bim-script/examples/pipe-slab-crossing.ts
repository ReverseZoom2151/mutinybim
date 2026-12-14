/** npm run example -- pipe-slab-crossing --showcase */
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, ids: ["dcw-riser-s3", "san-lav3-s4", "slab-l2-main"] },
  parameters: {
    saved_model: { type: "text", label: "Exact saved model ID", default: "showcase-demo", maxLength: 200 },
  },
  run(ctx, values) {
    for (const pipeId of ["dcw-riser-s3", "san-lav3-s4"]) {
      ctx.report(pipeId, checks.reviewPipeSlabCrossing(ctx, {
        modelId: values.saved_model, revision: ctx.model.revision, pipeId, slabId: "slab-l2-main",
      }));
    }
  },
});
