/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { InMemoryCommitStore, Sequencer, serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, units, type BenchmarkSetOutCsv, type BenchmarkSetOutSpec, type ScriptContext } from "../src";

const FEATURES = serverProtocol().features;
const CRS = { crsCode: "LOCAL:SITE-1", horizontalDatum: "Site 1 Grid", verticalDatum: "Site 1 Level" } as const;
const HEADER = "benchmark_id,easting,northing,elevation,coordinate_unit,crs,horizontal_datum,vertical_datum,model_id,revision,site_version";
const empty: ModelState = { modelId: "set-out-fixture", revision: 3 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function fixture(horizontal = CRS.horizontalDatum as string): Promise<ModelState> {
  const authority = await Sequencer.start(new InMemoryCommitStore(empty));
  authority.setUpgradePolicy((feature) => FEATURES.includes(feature));
  const result = await authority.submit({
    baseRevision: empty.revision, idempotencyKey: "save-reviewed-control", actor: { id: "survey-editor", name: "Survey Editor", kind: "human" },
    command: { type: "set_site_crs", crs: { ...CRS, horizontalDatum: horizontal, linearUnit: "m", gridScaleFactor: 0.9998, benchmarks: [
      { id: "BM-01", name: "West", eastingMm: 120000, northingMm: 250000, elevationMm: -6500 },
      { id: "BM-02", name: "East", eastingMm: 130250, northingMm: 260000, elevationMm: 7245 },
      { id: "E-ONLY", name: "Elevation only", elevationMm: 123 },
      { id: "=unsafe-text", name: "Unusual imported benchmark", eastingMm: 1, northingMm: 2, elevationMm: 3 },
    ] } },
  });
  if (result.status !== "committed") throw new Error("The set-out fixture could not be saved.");
  return authority.head();
}

const baseSpec = (model: ModelState): BenchmarkSetOutSpec => ({ ...CRS, revision: model.revision, benchmarks: ["BM-02", "BM-01"], unit: "m" });

async function outputCsv(model: ModelState, spec: BenchmarkSetOutSpec, options: { reads?: ScriptReads; before?: (ctx: ScriptContext) => void } = {}) {
  const script = defineScript({
    kind: "layout", reads: options.reads ?? { kinds: ["site"] }, parameters: {},
    run(ctx) {
      options.before?.(ctx);
      ctx.report("benchmarks", building.benchmarkSetOutCsv(ctx, spec));
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sample" });
  if (result.kind !== "edits") throw new Error("Expected an edit report.");
  expect(result.report?.[0]?.value).toBeDefined();
  return { result: result.report?.[0]?.value as BenchmarkSetOutCsv, output: result };
}

describe("saved site benchmark set-out CSV", () => {
  let model: ModelState;
  beforeAll(async () => { model = await fixture(); });

  it("writes only selected saved points in requested order, with frame, unit and revision on each row", async () => {
    const before = JSON.stringify(model);
    const { result, output } = await outputCsv(model, baseSpec(model));
    expect(output.batches).toEqual([]);
    expect(result).toEqual({
      status: "ready", scope: "saved_site_benchmarks", modelId: "set-out-fixture", revision: 4, siteVersion: 1, unit: "m", selected: ["BM-02", "BM-01"],
      csv: [
        HEADER,
        "BM-02,130.25,260,7.245,m,LOCAL:SITE-1,Site 1 Grid,Site 1 Level,set-out-fixture,4,1",
        "BM-01,120,250,-6.5,m,LOCAL:SITE-1,Site 1 Grid,Site 1 Level,set-out-fixture,4,1",
        "",
      ].join("\n"),
    });
    expect(JSON.stringify(model)).toBe(before);
  });

  it("distinguishes international and US survey feet, and never applies the grid scale factor", async () => {
    const ft = (await outputCsv(model, { ...baseSpec(model), benchmarks: ["BM-01"], unit: "ft" })).result;
    const ftUS = (await outputCsv(model, { ...baseSpec(model), benchmarks: ["BM-01"], unit: "ftUS" })).result;
    if (ft.status !== "ready" || ftUS.status !== "ready") throw new Error("Missing CSV.");
    const us = ftUS.csv.split("\n")[1]?.split(",");
    const international = ft.csv.split("\n")[1]?.split(",");
    expect(Number(us?.[1])).toBeCloseTo(120 / (1200 / 3937), 8);
    expect(Number(international?.[1])).toBeCloseTo(120 / 0.3048, 8);
    expect(us?.[4]).toBe("ftUS");
    expect(international?.[4]).toBe("ft");
    expect(us?.[1]).not.toBe(international?.[1]);
  });

  it("uses the original input data even after a new point or change was staged in the same script", async () => {
    const before = (ctx: ScriptContext) => building.setSiteCrs(ctx, { benchmarks: [
      { id: "BM-01", name: "Staged replacement", easting: units.m(999), northing: units.m(999), elevation: units.m(999) },
      { id: "NEW", name: "Staged addition", easting: units.m(2), northing: units.m(3), elevation: units.m(4) },
    ] });
    const spec = { ...baseSpec(model), benchmarks: ["BM-01"] };
    const saved = await outputCsv(model, spec);
    const staged = await outputCsv(model, spec, { before });
    expect(staged.output.batches).toHaveLength(1);
    expect(staged.result).toEqual(saved.result);
    expect((await outputCsv(model, { ...spec, benchmarks: ["NEW"] }, { before })).result).toMatchObject({ status: "not_checked", reason: expect.stringContaining("not saved") });
    expect((await outputCsv(model, spec, { reads: {}, before })).result).toMatchObject({ status: "not_checked", reason: expect.stringContaining("saved site") });
  });

  it("escapes quotes and commas in the saved coordinate frame without changing its text", async () => {
    const horizontalDatum = 'Field, "north"';
    const quoted = await fixture(horizontalDatum);
    const { result } = await outputCsv(quoted, { ...baseSpec(quoted), horizontalDatum });
    if (result.status !== "ready") throw new Error(JSON.stringify(result));
    expect(result.csv).toContain('"Field, ""north"""');
  });

  it.each([
    ["stale revision", { revision: 3 }, "not the authorized input revision"],
    ["different CRS", { crsCode: "LOCAL:ELSEWHERE" }, "exactly match"],
    ["different horizontal datum", { horizontalDatum: "Other Grid" }, "exactly match"],
    ["different vertical datum", { verticalDatum: "" }, "exactly match"],
    ["empty selection", { benchmarks: [] }, "1 to 32 distinct"],
    ["duplicate selection", { benchmarks: ["BM-01", "BM-01"] }, "1 to 32 distinct"],
    ["missing id after a good row", { benchmarks: ["BM-01", "not-saved"] }, "not saved"],
    ["incomplete point after a good row", { benchmarks: ["BM-01", "E-ONLY"] }, "all three"],
    ["identifier with spreadsheet syntax", { benchmarks: ["=unsafe-text"] }, "cannot be carried safely"],
  ] satisfies readonly (readonly [string, Partial<BenchmarkSetOutSpec>, string])[])("returns no CSV for %s", async (_label, over, reason) => {
    const { result, output } = await outputCsv(model, { ...baseSpec(model), ...over });
    expect(output.batches).toEqual([]);
    expect(result).toMatchObject({ status: "not_checked", reason: expect.stringContaining(reason) });
    expect(result).not.toHaveProperty("csv");
  });
});
