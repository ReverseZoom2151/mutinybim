/** Apply selected supplied CSV rows to the instance field on a synthetic schedule.
 * Run with npm run example -- schedule-csv-handoff.
 * With prepare=false use the already saved schedule. With applyRows=false
 * inspect the source and mapping without staging a CSV write.
 */
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

const csv = "Mark,Length,Unit\nCSV-1,2.5,m\nCSV-2,,m\nCSV-3,96,in\nCSV-4,9,m\nCSV-9,1,m\n";
const expectedCsvHash = "sha256:64db89d1bf4de8242b551d871226dc379d538efa75a2222be6e756abaddda463";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "view", "sheet"] },
  parameters: {
    prepare: { type: "boolean", label: "Create a separate synthetic schedule and four parts", default: true },
    applyRows: { type: "boolean", label: "Stage only the reviewed CSV lines", default: true },
  },
  run(ctx, { prepare, applyRows }) {
    const schedule = "example-csv-schedule";
    if (prepare) {
      const level = building.level(ctx, { id: "example-csv-level", name: "CSV Handoff", elevation: units.m(20) });
      const type = "example.supplied_csv_box";
      const box = parts.part("CSV quantity example", { type: "Synthetic", category: "generic" });
      box.instanceParam("example_csv_run_length", { label: "Supplied run length", kind: "number", unit: "m" });
      box.box({ length: units.mm(400), width: units.mm(400), height: units.mm(400) });
      ctx.edit({ type: "save_part_types", types: [{ typeId: type, definition: box.build() }] });
      for (const [n, mark] of ["CSV-1", "CSV-2", "CSV-3", "CSV-4"].entries()) {
        equipment.place(ctx, { id: `example-csv-part-${n + 1}`, level, type, at: { x: units.m(300 + n), y: units.m(300) }, mark });
      }
      documents.schedule(ctx, { id: schedule, name: "Supplied CSV quantities", category: "generic", columns: ["mark", "example_csv_run_length"] });
      const sheet = documents.sheet(ctx, { number: "G-908", name: "Supplied CSV Quantity Handoff" });
      documents.place(ctx, sheet, schedule, { x: units.mm(250), y: units.mm(150) });
    }
    const result = documents.editScheduleCells(ctx, schedule, {
      csv, expectedCsvHash, match: { csv: "Mark", column: "mark" },
      columns: [{ csv: "Length", column: "example_csv_run_length", unitFrom: "Unit" }],
      apply: applyRows ? [2, 3, 4, 6] : [],
    });
    if (prepare || result.edited) ctx.note({ publicNote: "Review supplied line lengths on a separate synthetic quantity handoff. These amounts were not measured by the model." });
    ctx.label("Review the pinned supplied CSV and its selected schedule cells");
    ctx.report("Supplied CSV lines", result.csv);
  },
});
