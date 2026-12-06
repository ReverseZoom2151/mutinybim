/** @jest-environment node */
import { resolve } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildSheetSceneFor, executeCommand, sceneToSvg, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";

const root = resolve(__dirname, "../../..");
const source = KIT_EXAMPLE_SOURCES["structural-beam-sheet-evidence"] ?? "";
const run = (model: ModelState, script = source) => runScriptThroughCoreTools(model, script, { repoRoot: root, apply: false, acceptReports: true });

type Report = {
  runKey: string;
  evidence: null | {
    baseRevision: number;
    sheet: { displayed: { path: string; printedText: string }[] };
    beam: { liveDeflectionMm: number | null; totalDeflectionMm: number | null };
  };
  issues: { message: string; elementIds?: string[] }[];
};

function report(result: Awaited<ReturnType<typeof run>>): Report {
  if (!result.ok || result.preview?.status !== "reported") throw new Error(JSON.stringify(result.preview ?? result.checked));
  expect(result.applied).toBeNull();
  expect(result.preview.apply_with).toBeUndefined();
  return (result.preview.report as { value: Report }[])[0]!.value;
}

it("pins the core-tools receipt to an exact beam row and distinguishes a missing live load from zero", async () => {
  const model = createShowcaseDemoModel();
  const first = await run(model);
  const original = report(first);
  expect(first.model.revision).toBe(model.revision);
  expect(original.runKey).toMatch(/^[a-f0-9]+$/);
  expect(original.issues).toEqual([]);
  expect(original.evidence).toMatchObject({
    baseRevision: model.revision,
    sheet: { id: "sheet-s301", viewId: "view-sched-beams", viewportId: "vp-sched-beams" },
    beam: {
      id: "bm-l2-b4", uniformDeadNPerM: expect.any(Number), uniformLiveNPerM: expect.any(Number),
      pointLoads: [{ label: "RTU-1", loadN: expect.any(Number), stationMm: expect.any(Number) }],
      deckInputs: [{ elementId: "deck-roof-east", status: "modeled_rate", ratePa: expect.any(Number) }],
    },
    method: { evaluatedCriteria: [], professionalReview: "not_recorded" },
  });
  const draw = sceneToSvg(buildSheetSceneFor(model, "sheet-s301", { projectName: "Synthetic evidence" })).replace(/\u00a0/g, " ");
  expect(original.evidence?.sheet.displayed.map((cell) => cell.printedText)).toEqual(["0.26 in", "L/1032", "0.30 in", "L/877"]);
  for (const cell of original.evidence?.sheet.displayed ?? []) expect(draw).toContain(cell.printedText);
  expect(original.evidence?.beam.totalDeflectionMm).toBeGreaterThan(original.evidence!.beam.liveDeflectionMm!);

  const edit = withUpgradePolicy(() => true, () =>
    executeCommand(model, { type: "set_element_values", elementIds: ["deck-roof-east"], values: { "struct.occupancy": null } }));
  if (!edit.ok) throw new Error(edit.error.message);
  const after = { ...edit.model, revision: (model.revision + 1) as Revision };
  const next = await run(after);
  const missing = report(next);
  expect(next.model.revision).toBe(after.revision);
  expect(missing.runKey).not.toBe(original.runKey);
  expect(missing.evidence).toMatchObject({ baseRevision: after.revision,
    beam: { liveDeflectionMm: null, totalDeflectionMm: expect.any(Number),
      deckInputs: [{ status: "missing_use", elementId: "deck-roof-east", ratePa: null }] } });
  expect(missing.evidence?.beam.totalDeflectionMm).toBeGreaterThan(0);
  expect(missing.evidence?.sheet.displayed.find((cell) => cell.path === "max_live_deflection")?.printedText).toBe("");
  expect(missing.issues).toEqual(expect.arrayContaining([expect.objectContaining({ elementIds: ["bm-l2-b4", "deck-roof-east"] })]));

  const stale = report(await run(after, source.replace("expected_base_revision: ctx.model.revision", `expected_base_revision: ${model.revision}`)));
  expect(stale.evidence).toBeNull();
  expect(stale.issues[0]?.message).toContain("model revision changed");
  const wrongSheet = report(await run(model, source.replace('sheet_id: "sheet-s301"', 'sheet_id: "sheet-s101"')));
  expect(wrongSheet.evidence).toBeNull();
  expect(wrongSheet.issues[0]?.message).toContain("placed exactly once");
  const partial = await run(model, source.replace('reads: { calc: ["struct.beam_sheet_evidence"] }', 'reads: { kinds: ["beam", "sheet", "view"] }'));
  expect(partial.preview).toMatchObject({ status: "stopped", message: expect.stringContaining("reads bring only part of it") });
  expect(partial.applied).toBeNull();
}, 120_000);
