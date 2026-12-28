/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
// building.reviewSurveyControl / addSurveyBenchmark, and the survey-control example on sites that are not its demo.
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type SiteBenchmark } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/survey-control";
import { building, defineScript, runScript, sliceModel, units, type ScriptOutput } from "../src";

const USFT = 1_200_000 / 3937;
const FRAME = { crsCode: "EPSG:2283", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "ftUS" } as const;

function model(commands: readonly Command[]): ModelState {
  const initial: ModelState = { modelId: "survey-control-kit", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
    const applied = executeCommand(m, command);
    if (!applied.ok) throw new Error(applied.error.message);
    return { ...applied.model, revision: asRevision(m.revision + 1) };
  }, initial));
}
const level: Command = { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 };
const crsEdit = (crs: Record<string, unknown>): Command => ({ type: "set_site_crs", crs } as Command);
const ownBenchmark: SiteBenchmark = { id: "BM-1", name: "BM-1", elevationMm: 100 * USFT, eastingMm: 5 * USFT, northingMm: 5 * USFT, description: "Owner's monument" };

async function runOn(start: ModelState, script: Parameters<typeof runScript>[0] = example): Promise<ScriptOutput> {
  return runScript(script, { slice: { ...sliceModel(start, script.manifest.reads), features: Object.values(PROTOCOL_FEATURES) }, values: {}, scriptHash: "sha256:survey-control-kit" });
}
const siteEdits = (out: ScriptOutput) => (out.kind === "edits" ? out.batches.flatMap((b) => b.commands).filter((c) => c.type === "set_site_crs") : []);

describe("the survey-control example leaves a site that isn't its demo alone", () => {
  it("never replaces saved benchmarks on a site with no CRS code", async () => {
    const start = model([level, crsEdit({ benchmarks: [ownBenchmark] })]);
    await expect(runOn(start)).rejects.toThrow(/no saved CRS code/);
  });

  it("only reads on a site in the same frame with its own benchmarks", async () => {
    const start = model([level, crsEdit({ ...FRAME, benchmarks: [ownBenchmark, { ...ownBenchmark, id: "BM-2", name: "BM-2", description: "Owner's BM-2" }] })]);
    const out = await runOn(start);
    expect(siteEdits(out)).toEqual([]);
    if (out.kind !== "edits") throw new Error("expected a preview");
    expect(out.label).toContain("staged nothing");
  });

  it("seeds an empty site and stages only CP-10", async () => {
    const out = await runOn(model([level]));
    const edits = siteEdits(out);
    expect(edits).toHaveLength(2);
    const last = edits[1] as { crs: { benchmarks: readonly { id: string }[] } };
    expect(last.crs.benchmarks.map((b) => b.id)).toEqual(["BM-2", "BM-3", "BM-4", "CP-10"]);
  });
});

describe("building.reviewSurveyControl tolerances", () => {
  const review = (tolerance: unknown) => defineScript({
    kind: "layout", reads: { kinds: ["site"] }, parameters: {},
    run(ctx) {
      ctx.report("review", building.reviewSurveyControl(ctx, {
        source: { id: "owner" }, crs: FRAME.crsCode, horizontalDatum: FRAME.horizontalDatum, verticalDatum: FRAME.verticalDatum, units: "ftUS",
        csv: "id,easting,northing,elevation\nBM-1,5,5,100", tolerance: { horizontal: tolerance, vertical: units.mm(5) } as never,
      }));
    },
  });
  const start = model([level, crsEdit({ ...FRAME, benchmarks: [ownBenchmark] })]);

  it("refuses a length with a hand-written unit field, which would be read as metres", async () => {
    await expect(runOn(start, review({ kind: "length", value: 1, unit: "in" }))).rejects.toThrow(/tolerance\.horizontal must be a length made with units\.\*.*it also has unit/);
  });

  it("reads units.in(1) as 25.4 mm", async () => {
    const out = await runOn(start, review(units.in(1)));
    if (out.kind !== "edits") throw new Error("expected a preview");
    expect((out.report?.[0]?.value as { toleranceMm: { horizontal: number } }).toleranceMm.horizontal).toBeCloseTo(25.4, 9);
  });
});

describe("building.addSurveyBenchmark", () => {
  const stage = (switchTo: string | null) => defineScript({
    kind: "layout", reads: { kinds: ["site"] }, parameters: {},
    run(ctx) {
      const review = building.reviewSurveyControl(ctx, {
        source: { id: "owner" }, crs: FRAME.crsCode, horizontalDatum: FRAME.horizontalDatum, verticalDatum: FRAME.verticalDatum, units: "ftUS",
        csv: "id,easting,northing,elevation\nCP-1,50,50,100", tolerance: { horizontal: units.mm(10), vertical: units.mm(5) },
      });
      if (switchTo) building.setSiteCrs(ctx, { verticalDatum: switchTo });
      building.addSurveyBenchmark(ctx, review.points[0]!);
    },
  });
  const start = model([level, crsEdit({ ...FRAME, benchmarks: [ownBenchmark] })]);

  it("refuses a row reviewed under NAVD88 once the site is on NGVD29 in the same unit", async () => {
    await expect(runOn(start, stage("NGVD29"))).rejects.toThrow(/CP-1 was reviewed in vertical datum NAVD88 \(now NGVD29\)/);
  });

  it("adds the row while the site is still in the frame it was reviewed in", async () => {
    const edits = siteEdits(await runOn(start, stage(null)));
    expect((edits[0] as { crs: { benchmarks: readonly { id: string }[] } }).crs.benchmarks.map((b) => b.id)).toEqual(["BM-1", "CP-1"]);
  });
});
