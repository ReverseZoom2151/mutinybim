/**
 * A sprinkler head is a pipe accessory part whose type says how it is
 * mounted (sprinkler_orientation: Pendent, Upright, Sidewall or Concealed).
 * That value makes it a sprinkler head: the IFC export writes it as
 * IfcFireSuppressionTerminal SPRINKLER, and a schedule of pipe accessories
 * with an orientation lists it. A plain valve has no orientation and stays off.
 * Run on an empty model, or set `showcase` to true to read P-001's schedule.
 */
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "view"] },
  parameters: { showcase: { type: "boolean", label: "Read the Showcase Sprinkler Head Schedule", default: false } },
  run(ctx, { showcase }) {
    let schedule = "Sprinkler Head Schedule";
    if (!showcase) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const head = parts.part("Sprinkler head", { type: "Pendent, K5.6", category: "pipe_accessory" });
      head.param("sprinkler_orientation", { label: "Orientation", value: "Pendent" });
      head.param("k_factor", { label: "K-factor", value: 5.6 });
      head.cylinder({ diameter: units.in(1), height: units.in(2) });
      const valve = parts.part("Ball valve", { type: "1 in", category: "pipe_accessory" });
      valve.box({ length: units.in(3), width: units.in(2), height: units.in(2) });
      ctx.edit({ type: "save_part_types", types: [
        { typeId: "example.sprinkler_head.pendent", definition: head.build() },
        { typeId: "example.ball_valve.1in", definition: valve.build() },
      ] });
      equipment.place(ctx, { level, type: "example.sprinkler_head.pendent", at: { x: units.ft(10), y: units.ft(10) }, height: units.ft(9), mark: "SH-DEMO" });
      equipment.place(ctx, { level, type: "example.ball_valve.1in", at: { x: units.ft(14), y: units.ft(10) }, height: units.ft(9), mark: "BV-DEMO" });
      schedule = documents.schedule(ctx, {
        name: schedule, classes: ["mep.pipe_accessory"], sort: ["mark"],
        columns: ["mark", { id: "orientation", kind: "parameter", path: "sprinkler_orientation", heading: "ORIENTATION" }],
        filters: [{ path: "sprinkler_orientation", op: "present" }],
      });
      ctx.note({ publicNote: "Demonstrate that a pipe accessory with an orientation is scheduled as a sprinkler head." });
    }
    const rows = documents.scheduleRows(ctx, schedule).rows.map((row) => ({ mark: row.cells.mark, orientation: row.cells.orientation }));
    if (rows.length === 0) throw new Error(`${schedule} lists no sprinkler heads. Set sprinkler_orientation on the head's part type.`);
    ctx.label(showcase ? "Read the Showcase sprinkler heads" : "Place a sprinkler head and a valve, and schedule the heads");
    ctx.report("Sprinkler heads", { schedule, rows });
  },
});
