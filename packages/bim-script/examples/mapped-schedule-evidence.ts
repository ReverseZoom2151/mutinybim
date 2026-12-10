/** Build a synthetic saved target and a typed source citation, then review only the chosen cell. */
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

const scheduleId = "o14-example-schedule";
const assetRef = "g19-synthetic-drawing.pdf";
const digest = "sha256:3aa0540e0bc814c2abc5cba1f3f72d05ce1331b209602f7cffd44862d17d3b35";
export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "view", "sheet", "determination"] },
  parameters: {
    prepare: { type: "boolean", label: "Create the synthetic saved review", default: true },
    confirm: { type: "text", label: "Paste the reviewed receipt digest only to propose the selected edit", default: "" },
  },
  run(ctx, { prepare, confirm }) {
    ctx.label("Review one exact saved PDF quantity against a native schedule");
    if (prepare) {
      const level = building.level(ctx, { id: "o14-example-level", name: "PDF Quantity Review", elevation: units.m(20) });
      const type = "example.o14-cited-box";
      const p = parts.part("Cited quantity example", { type: "Synthetic", category: "generic" });
      p.instanceParam("o14_reviewed_clearance", { label: "Reviewed clearance", kind: "number", unit: "m" });
      p.box({ length: units.mm(400), width: units.mm(400), height: units.mm(400) });
      ctx.edit({ type: "save_part_types", types: [{ typeId: type, definition: p.build() }] });
      for (const [i, id] of ["o14-example-select", "o14-example-keep"].entries())
        equipment.place(ctx, { id, level, type, at: { x: units.m(340 + i), y: units.m(340) }, mark: "PDF-" + (i + 1) });
      documents.schedule(ctx, { id: scheduleId, name: "Cited clearance review", category: "generic", columns: ["mark", "o14_reviewed_clearance"] });
      const sheet = documents.sheet(ctx, { number: "G-914", name: "Selected PDF quantity mappings" });
      documents.place(ctx, sheet, scheduleId, { x: units.mm(250), y: units.mm(180) });
      ctx.decisions.record({ determinationId: "o14-example-source", subject: { kind: "model" }, key: "drawing.reviewed_clearance",
        value: "cited", status: "recorded", decidedBy: "Synthetic reviewer", reasoning: "Retain the typed observation from the synthetic PDF diagram.",
        inputs: [{ key: "drawing.cited_clearance", value: 950, unit: "mm", evidence: { assetRef, digest, reading: "direct",
          locator: { kind: "pdf_page", page: 2, region: { left: 0.1, right: 0.7, top: 0.2, bottom: 0.32 } } } }],
      });
      return;
    }
    const row = documents.scheduleRows(ctx, scheduleId).rows.find((item) => item.element === "o14-example-select");
    if (!row) throw new Error("Open the saved synthetic review first.");
    // This known pin is for the synthetic example. For a real project, reopen
    // the authorized original and observe its bytes/page before each stage.
    const result = documents.stageMappedScheduleEvidence(ctx, scheduleId, { expectedRevision: ctx.model.revision,
      mappings: [{ rowKey: row.key, columnId: "o14_reviewed_clearance", determinationId: "o14-example-source",
        inputKey: "drawing.cited_clearance", observed: { assetRef, digest, page: 2 } }],
      ...(confirm ? { confirm } : {}),
    });
    if (result.status === "proposed")
      ctx.note({ publicNote: "Set the one reviewer-selected clearance from the exact PDF citation. Other schedule rows are untouched." });
    ctx.report("Selected source and destination", result);
  },
});
