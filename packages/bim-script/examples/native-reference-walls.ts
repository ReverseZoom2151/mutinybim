// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, ids: ["w-l1-stall-1", "w-l1-stall-2"] },
  parameters: {},
  run(ctx) {
    ctx.label("Inspect native axes before selecting a saved version");
    ctx.report("Wall axes in local millimetres", documents.inspectNativeWalls(ctx, ["w-l1-stall-1", "w-l1-stall-2"]));
  },
});
