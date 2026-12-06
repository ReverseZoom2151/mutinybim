// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["opening", "wall"] },
  parameters: { library: { type: "boolean", label: "Revise the fictional library entry", default: false } },
  run(ctx, { library }) {
    ctx.label("Move the selected opening on the disposable synthetic model");
    building.moveOpening(ctx, "fixture-opening", { x: units.mm(library ? 300 : 600), y: units.mm(0) });
  },
});
