// SPDX-License-Identifier: Apache-2.0
/** Synthetic geometry to check offsets and embedment. Dimensions are illustrative. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["component", "part", "element_type"] },
  parameters: {},
  run(ctx) {
    ctx.label("Check a bollard embedded in its footing");
    ctx.note({ publicNote: "Use explicit heights to compare the bollard and footing after placement." });
    const mm = units.mm;
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { id: "L1", name: "Level 1", elevation: mm(0) });
    const footing = building.footing(ctx, {
      id: "sample-pad", level, at: { x: mm(-6000), y: mm(-6000) },
      width: mm(610), depth: mm(610), thickness: mm(1675),
    });
    ctx.edit({
      type: "create_element", kind: "component", label: "Sample bollard", category: "bollard",
      elementId: "sample-post", levelId: level, placement: { kind: "point", position: { x: -6000, y: -6000 } },
      size: { widthMm: 168, depthMm: 168, heightMm: 1525 }, baseOffsetMm: -425,
      support: { elementId: footing, embedMm: 425 },
    });
    ctx.report("Bollard support", building.componentSupport(ctx, "sample-post"));
  },
});
