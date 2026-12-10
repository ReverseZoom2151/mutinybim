// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, equipment, parts, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });

export default defineScript({
  kind: "layout",
  reads: { ids: ["flow-receive", "flow-stage", "flow-corridor", "sample-flow-machine-a", "sample-flow-machine-b"],
    levels: true, partTypes: ["sample.flow-machine"] },
  parameters: {
    prepare: { type: "boolean", label: "Preview synthetic saved equipment and route geometry", default: false },
  },
  run(ctx, { prepare }) {
    if (prepare) {
      const level = building.level(ctx, { id: "sample-flow-level", name: "Material flow review floor", elevation: units.m(60) });
      const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
      building.space(ctx, { id: "flow-receive", name: "Receiving", number: "11", level, outline: rect(0, 0, 3, 10) });
      building.space(ctx, { id: "flow-stage", name: "Staging", number: "12", level, outline: rect(9, 0, 12, 10) });
      building.space(ctx, { id: "flow-corridor", name: "Notched corridor", number: "13", level,
        outline: [at(0, 0), at(12, 0), at(12, 10), at(8, 10), at(8, 4), at(4, 4), at(4, 10), at(0, 10)] });
      const definition = parts.part("Synthetic handler", { category: "mechanical_equipment", type: "Handler" })
        .box({ length: units.m(1.2), width: units.m(0.8), height: units.m(1) }).build();
      ctx.edit({ type: "save_part_types", label: "Synthetic flow handler", types: [{ typeId: "sample.flow-machine", definition }] });
      equipment.place(ctx, { id: "sample-flow-machine-a", type: "sample.flow-machine", level, at: at(10.5, 6), rotationDeg: 90 });
      equipment.place(ctx, { id: "sample-flow-machine-b", type: "sample.flow-machine", level, at: at(6, 2), rotationDeg: 90 });
      ctx.note({ publicNote: "Build a synthetic equipment and circulation comparison without operational ratings or requirements." });
      ctx.label("Draw two equipment alternatives for separate saved review");
      return;
    }
    ctx.label("Compare declared paths in a separately saved synthetic production layout");
    ctx.report("Directed layout alternatives", building.compareMaterialFlowAlternatives(ctx, {
      zones: [
        { id: "receiving", role: "receiving", spaceId: "flow-receive", label: "Receiving" },
        { id: "staging", role: "storage", spaceId: "flow-stage", label: "Staging" },
        { id: "circulation", role: "processing", spaceId: "flow-corridor", label: "Reviewed corridor outline" },
      ],
      direction: { from: "receiving", to: "staging" },
      corridorZoneId: "circulation",
      assumption: "This synthetic corridor outline bounds the selected centerline in plan. No equipment sweep or operational claims.",
      minimumEdgeMargin: units.mm(500),
      alternatives: [
        { id: "shortcut", path: [at(2, 5), at(10, 5)], equipment: [{ partId: "sample-flow-machine-a", zoneId: "staging" }] },
        { id: "around-notch", path: [at(2, 5), at(2, 2), at(10, 2), at(10, 5)], equipment: [{ partId: "sample-flow-machine-b", zoneId: "staging" }],
          omitted: [{ id: "wrapper", label: "Pallet wrapper", reason: "Not selected yet, so no footprint is modeled." }] },
      ],
      cycleAssumptions: [{ id: "pallets", statement: "Declared by the reviewer: one pallet every four minutes. Not checked." }],
    }));
  },
});
