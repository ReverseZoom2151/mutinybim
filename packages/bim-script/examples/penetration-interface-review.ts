// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, equipment, parts, routes, units } from "@permitzip/bim-script";

const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["opening", "wall", "determination", "part", "part_type", "run_segment", "mep_system"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Coordination level", elevation: mm(0) });
    const wall = building.walls(ctx, { level, points: [at(0, 0), at(4000, 0)], thickness: mm(150), height: mm(2800) });
    const openingId = building.door(ctx, { wall: wall.element(1), along: mm(1700), width: mm(900), height: mm(2000), mark: "Opening mock-up" });
    const type = parts.part("Coordination equipment", { type: "Synthetic", category: "mechanical_equipment" });
    type.box({ length: mm(500), width: mm(300), height: mm(500) });
    const typeId = "example.penetration-source";
    ctx.edit({ type: "save_part_types", types: [{ typeId, definition: type.build() }] });
    const placed = equipment.place(ctx, { level, type: typeId, at: at(2500, 1800), mark: "EQ-1" });
    const branch = routes.along(ctx, { level, domain: "duct", system: { id: "sample-air", kind: "supply_air", name: "Sample supply" },
      size: routes.rect(mm(300), mm(200)), height: mm(1900), points: [at(1700, 0), at(1700, 1500)] });
    const review = documents.recordOpeningReview(ctx, {
      openingId, owner: "Coordination lead", decidedBy: "Sample reviewer", reason: "Register the named interface before checking the plan.", disposition: "proposed",
      interfaceRequest: { equipmentId: placed.id, inlet: { elementId: branch.segment(1), port: "start" }, center: at(1700, 0), width: mm(900), height: mm(2000),
        tolerance: mm(5), sleeveOwner: "Mechanical installer", firestopOwner: "Specialty installer" },
    });
    ctx.report("Proposed review", review);
    ctx.report("Saved opening schedule before approval", documents.reviewedOpenings(ctx));
  },
});
