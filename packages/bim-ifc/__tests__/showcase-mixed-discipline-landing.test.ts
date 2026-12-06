/** @jest-environment node */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asRevision, DEFAULT_SETTINGS, landImport, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { danglingReferences, exportIfc, importIfc, readStep } from "../src";

it("lands all accepted mixed-discipline Showcase IFC records without dropping any at apply", () => {
  const model = createShowcaseDemoModel("ifc-mixed-discipline-landing");
  const target: ModelState = { modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = exportIfc({
    model,
    project: { id: "3f6b2d18-9c4e-4a71-8e05-b2d7c9a1e640", name: "Synthetic Showcase" },
    timeStamp: "2026-12-06T00:00:00",
  });
  expect(danglingReferences(readStep(out.text))).toEqual([]);
  const plan = importIfc(out.text, {
    model: target,
    referenceId: "ref",
    sourceKey: "audit",
    sourceId: "source",
    label: "Round trip",
    disciplines: ["architecture", "structure", "mechanical", "electrical", "plumbing", "civil"],
  });

  // Prevent a pass if planning quietly stops offering an entire discipline's records.
  expect(plan.records.map((r) => r.kind)).toEqual(expect.arrayContaining([
    "beam", "column", "opening", "part", "run_segment", "run_fitting", "service_link", "wall",
  ]));
  for (const classId of ["mep.pipe", "mep.pipe_accessory", "struct.beam_steel"]) {
    const row = plan.report.classes.find((entry) => entry.classId === classId);
    expect(row?.converted).toBeGreaterThan(0);
    expect(row?.linked).toEqual([]);
  }

  // This tests the apply boundary, not just the import proposal. A valid plan
  // used to lose an entire chunk when several unrelated records were refused.
  const landed = withUpgradePolicy(() => true, () => landImport(target, plan.records));
  expect(landed.revisions).toBeGreaterThan(0);
  expect(landed.dropped).toEqual([]);
  expect(landed.dependents).toEqual([]);
  expect(Object.keys(landed.model.elements).sort()).toEqual(plan.records.map((r) => r.id).sort());
  expect(target.elements).toEqual({});
}, 120_000);
