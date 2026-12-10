// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

const rect = (minX: number, maxX: number, minY = 0, maxY = 2000) =>
  [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }];
const asMeasures = (points: ReturnType<typeof rect>) => points.map(({ x, y }) => ({ x: units.mm(x), y: units.mm(y) }));

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { use_showcase: { type: "boolean", label: "Read G-444 without edits", default: false } },
  run(ctx, values) {
    let slab = "slab-l2-main";
    let rooms = ["sp-201", "sp-202", "sp-203"];
    let stacked = "sp-101";
    let outsideScope = "roof-west-shed";
    if (!values.use_showcase) {
      ctx.note({ publicNote: "Set up a synthetic slab, an authored opening, and three room floor datums for comparison." });
      const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      const above = building.level(ctx, { name: "Contact Witness Upper", elevation: units.mm(4000) });
      slab = building.floor(ctx, { level, points: asMeasures(rect(0, 10000)), thickness: units.mm(200),
        holes: [asMeasures(rect(8000, 9000, 450, 1600))] });
      const flush = building.room(ctx, { level, name: "Flush room", number: "444-A", outline: asMeasures(rect(0, 6000)) });
      const raised = building.room(ctx, { level, name: "Raised room", number: "444-B", outline: asMeasures(rect(6000, 10000)) });
      ctx.edit({ type: "set_element_placement", elementId: raised, placement: {
        kind: "area", levelId: level, outline: rect(6000, 10000), offsetMm: 150, vertical: "bottom",
      } });
      rooms = [flush, raised];
      stacked = building.room(ctx, { level: above, name: "Stacked room", number: "444-C", outline: asMeasures(rect(0, 6000)) });
      // A real two-plane roof is not a slab, regardless of its overlapping outline.
      outsideScope = "contact-witness-gable";
      ctx.edit({ type: "create_element", kind: "architecture.roof", elementId: outsideScope, levelId: above,
        placement: { kind: "area", outline: rect(0, 6000) },
        values: { "architecture.roof_form": "gable", "architecture.slope_direction_deg": 0, "architecture.slope_rise": 0.1 },
      });
    }
    ctx.label("Compare projected and modeled contact areas");
    ctx.report("Plan coverage", building.floorRoomCoverage(ctx, slab, rooms));
    ctx.report("Modeled horizontal contact", building.floorRoomCoverage(ctx, slab, [...rooms, stacked], "horizontal_contact"));
    ctx.report("Unsupported roof surface", building.floorRoomCoverage(ctx, outsideScope, [rooms[0]!], "horizontal_contact"));
    ctx.report("Missing room source", building.floorRoomCoverage(ctx, slab, [rooms[0]!, "missing-coverage-room"], "horizontal_contact"));
  },
});
