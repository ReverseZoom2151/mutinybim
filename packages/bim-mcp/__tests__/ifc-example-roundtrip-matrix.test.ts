/** @jest-environment node */
import { resolve } from "node:path";
import { danglingReferences, exportIfc, importIfc, readStep } from "@permitzip/bim-ifc";
import { asRevision, DEFAULT_SETTINGS, landImport, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { runExample } from "../src/examples";

const repoRoot = resolve(__dirname, "../../..");
const disciplines = ["architecture", "structural", "mechanical", "electrical", "plumbing", "civil"];
const cases = [
  "small-office",
  "rooftop-unit",
  "plumbing-riser",
  "electrical-room",
  "mechanical-details",
  "civil-site",
  "fuel-gas-hybrid-pressure",
  "domestic-water-recirc-pressure-loss",
  "commercial-kitchen-dwv-grease",
  "data-hall-route-review",
] as const;

it.each(cases)("%s accounts for its IFC import after running the public script", async (name) => {
  const script = KIT_EXAMPLE_SOURCES[name];
  if (!script) throw new Error(`Missing registered source for ${name}`);
  const { model } = await runExample(script, { repoRoot, modelId: `roundtrip-${name}` });
  const { text, report } = exportIfc({
    model,
    project: { id: "ac72afe5-5a53-45cf-b334-31a005bf2373", name },
    timeStamp: "2026-12-06T00:00:00",
  });
  expect(danglingReferences(readStep(text))).toEqual([]);

  const target: ModelState = {
    modelId: `import-${name}`,
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
  const input = { model: target, referenceId: "reference", sourceId: name, sourceKey: "a1", label: name, disciplines };
  const proposal = importIfc(text, input);
  // Admit the element schema versions of the installed packs, not source design criteria.
  const landed = withUpgradePolicy(() => true, () => landImport(target, proposal.records));
  const records = new Map(proposal.records.map((record) => [record.id, record]));
  const accounted = [
    ...Object.values(landed.model.elements).map(({ id }) => id),
    ...landed.dropped.map(({ id }) => id),
    ...landed.dependents.map(({ id }) => id),
  ];
  expect(records.size).toBe(proposal.records.length);
  expect(accounted.sort()).toEqual([...records.keys()].sort());
  expect(target.elements).toEqual({});
  expect(target.revision).toBe(0);

  if (name === "mechanical-details") {
    expect(report.counts.elements).toBe(0);
    expect(proposal.records).toEqual([]);
  } else {
    expect(report.counts.elements).toBeGreaterThan(0);
    expect(proposal.report.converted).toBeGreaterThan(0);
    expect(landed.revisions).toBeGreaterThan(0);
  }

  expect(landed.dependents).toEqual([]);
  if (name === "commercial-kitchen-dwv-grease") {
    // Default landing must not silently adopt the source project's slope exception.
    const rejectedRuns = landed.dropped.filter(({ id }) => records.get(id)?.kind === "run_segment");
    const rejectedFittings = landed.dropped.filter(({ id }) => records.get(id)?.kind === "run_fitting");
    expect(landed.dropped).toHaveLength(4);
    expect(rejectedRuns.map(({ reason }) => reason)).toEqual([
      expect.stringMatching(/slopes .* need at least/),
      expect.stringMatching(/slopes .* need at least/),
    ]);
    expect(rejectedFittings.map(({ reason }) => reason)).toEqual([
      expect.stringMatching(/no live run segment/),
      expect.stringMatching(/no live run segment/),
    ]);


    const groups = proposal.report.pipeSlopeReview?.groups ?? [];
    expect(groups.map(({ status }) => status)).toEqual(["not_reviewed", "not_reviewed"]);
    const reviewed = importIfc(text, { ...input, reviewedPipeSlopeGroups: groups.map(({ sourceGroupId }) => sourceGroupId) });
    expect(reviewed.report.pipeSlopeReview?.groups.map(({ status }) => status)).toEqual(["planned", "planned"]);
    expect(reviewed.report.stayLinked).toBe(proposal.report.stayLinked);
    expect(reviewed.records.map(({ id }) => id).sort()).toEqual([...records.keys()].sort());

    const reviewedLanding = withUpgradePolicy(() => true, () => landImport(target, reviewed.records));
    expect(reviewedLanding.dropped).toEqual([]);
    expect(reviewedLanding.dependents).toEqual([]);
    expect(Object.keys(reviewedLanding.model.elements).sort()).toEqual([...records.keys()].sort());
  } else {
    expect(landed.dropped).toEqual([]);
  }

  if (name === "data-hall-route-review") {
    expect(proposal.report.stayLinked).toBe(0);
    expect(proposal.report.classes).toEqual(expect.arrayContaining([
      expect.objectContaining({ classId: "electrical.busway_path_segment", converted: 2 }),
      expect.objectContaining({ classId: "electrical.data_tray_segment", converted: 2 }),
    ]));
  }
}, 120_000);
