/** Compare two declared simultaneous load cases and optionally record draft assumptions.
 * Run with npm run example -- panel-load-scenarios. Showcase uses exact saved
 * LP-1 circuits on E-101, without creating any equipment or changing a rating.
 */
import { building, defineScript, documents, equipment, units } from "@permitzip/bim-script";

interface ScenarioRow {
  readonly name: string;
  readonly basis: string;
  readonly coincidence: number;
  readonly inrushVa: number | null;
  readonly simultaneousVa: number | null;
  readonly circuits: readonly { readonly linkId: string; readonly connectedVa: number }[];
}
interface Result {
  readonly refused?: string;
  readonly scenarios?: {
    readonly panelId: string;
    readonly reviewedModel: { readonly id: string; readonly revision: number };
    readonly rows: readonly ScenarioRow[];
  };
}

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "service_link", "service_catalog", "sheet", "determination"] },
  parameters: {
    showcase: { type: "boolean", label: "Read the saved Showcase circuits instead of making a synthetic panel", default: false },
    recordDraft: { type: "boolean", label: "Stage a draft Storybook record of these assumptions", default: false },
  },
  run(ctx, { showcase, recordDraft }) {
    if (recordDraft && !showcase) throw new Error("Use the saved Showcase circuits to record a draft tied to a saved revision.");
    let panel = "lp-1";
    let circuits = ["ckt-lp-gfci", "ckt-lp-rec"];
    if (!showcase) {
      const level = building.level(ctx, { name: "Scenario work sample", elevation: units.m(0) });
      panel = equipment.place(ctx, { level, type: "builtin:panelboard-125-208-1ph@1", at: { x: units.m(0), y: units.m(0) }, mark: "SC-1" }).id;
      circuits = ["example-scenario-circuit-1", "example-scenario-circuit-2"];
      for (const [i, linkId] of circuits.entries()) {
        const part = equipment.place(ctx, { level, type: "builtin:duplex-receptacle@1", at: { x: units.m(2 + i), y: units.m(0) }, mark: `SC-R${i + 1}` });
        ctx.edit({ type: "create_service_link", linkId, sourceId: panel, positions: [i * 2 + 1], electrical: { ratingA: 20 }, members: [{ elementId: part.id }] });
      }
      const schedule = documents.formSchedule(ctx, { kind: "panel", name: "Scenario sample panel", element: panel });
      const sheet = documents.sheet(ctx, { number: "E-931", name: "Simultaneous Load Scenario Review" });
      documents.place(ctx, sheet, schedule, { x: units.mm(250), y: units.mm(300) });
    } else {
      ctx.report("Sheet", ctx.model.ofKind("sheet").find((sheet) => sheet.number === "E-101")?.number ?? "No E-101 on this model");
    }
    const result = ctx.read<Result>("electrical.loads", { panel, scenarios: [
      { name: "Both selected circuits", circuits, coincidence: 0.75, inrush_va: 300, basis: "Synthetic reviewed overlap assumption with a separately declared starting allowance." },
      { name: "First circuit only", circuits: circuits.slice(0, 1), coincidence: 1, basis: "Synthetic single-circuit comparison. No starting allowance declared." },
    ] });
    if (!result.scenarios) throw new Error(result.refused ?? "The scenario inputs could not be read.");
    ctx.report("Declared load scenarios", result.scenarios);
    if (recordDraft) {
      const { reviewedModel, rows, panelId } = result.scenarios;
      for (const row of rows) {
        if (row.simultaneousVa === null) throw new Error("Complete the selected circuit inputs before saving a scenario draft.");
        ctx.decisions.record({
          subject: { kind: "element", id: panelId }, key: "electrical.declared_load_scenario", title: row.name,
          status: "draft", value: row.simultaneousVa, unit: "VA",
          reasoning: `${row.basis} This is not adopted code demand, phase current, equipment rating or a design decision.`,
          decidedBy: "Synthetic scenario reviewer",
          inputs: [
            { key: "review.model", value: reviewedModel.id }, { key: "review.revision", value: reviewedModel.revision },
            { key: "scenario.coincidence", value: row.coincidence }, { key: "scenario.extra_starting_load", value: row.inrushVa ?? "Not declared", unit: "VA" },
            ...row.circuits.map((wire, i) => ({ key: `scenario.circuit.${i + 1}`, elementId: wire.linkId, value: wire.connectedVa, unit: "VA" })),
          ],
        });
      }
    }
    ctx.label("Review declared load scenarios, without choosing a rating");
  },
});
