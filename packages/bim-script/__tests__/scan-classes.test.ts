/**
 * @jest-environment node
 *
 * #5279 slice 8: a script reads which point classes a linked scan holds and narrows a cut, a wall fit and a plane fit
 * to the classes it names. A class the scan lacks gives an empty result and a reason, never an error.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { showcaseClassifiedScanCloud, showcaseScanCloud } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type ModelState, type ScanCloud } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, modelSliceSchema, runScript, sliceModel, units } from "../src";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);
const classified = showcaseClassifiedScanCloud();
const LINK = classified.linkId;

function model(): ModelState {
  const empty: ModelState = { modelId: "scan-classes", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const made = withFeatures(() => executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }));
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

async function run(clouds: readonly ScanCloud[], body: Parameters<typeof defineScript>[0]["run"], reads: ScriptReads = { levels: true, pointClouds: true }) {
  // A read-only run must report something, or the runner refuses it as a run with nothing to show.
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx, values) => { body(ctx, values); ctx.report("Checked", true); } });
  const slice = modelSliceSchema.parse(sliceModel(model(), script.manifest.reads, [], SERVER_FEATURES, {}, { pointClouds: [...clouds] }));
  return withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:scan-classes" }));
}

it("lists the classes a linked scan holds, in the file and in the sample", async () => {
  await run([classified], (ctx) => {
    const report = building.scanClasses(ctx, { link: LINK });
    expect(report.classified).toBe(true);
    expect(report.held.map((c) => [c.code, c.name])).toEqual([[2, "ground"], [4, "medium vegetation"], [6, "building"]]);
    expect(report.held.reduce((n, c) => n + c.filePoints, 0)).toBe(classified.pointCount);
    expect(report.held.reduce((n, c) => n + c.samplePoints, 0)).toBe(classified.points.length / 3);
    expect(report).toMatchObject({ wanted: null, missing: [], samplePoints: classified.points.length / 3, reason: null });
    const filtered = building.scanClasses(ctx, { link: LINK, classes: [6, 9] });
    expect(filtered.missing).toEqual([9]);
    expect(filtered.samplePoints).toBe(report.held.find((c) => c.code === 6)!.samplePoints);
    expect(filtered.reason).toBeNull();
  });
});

it("fits only building points: the hedge's false wall drops out", async () => {
  await run([classified], (ctx) => {
    const all = building.scanSlice(ctx, { link: LINK, level: "Level 1", at: units.m(1.2), thickness: units.mm(100) });
    expect(all.pointClasses).toHaveLength(all.count);
    expect(all.classes).toBeUndefined();
    expect(building.fitWalls(ctx, all)).toHaveLength(7);
    const buildingOnly = building.scanSlice(ctx, { link: LINK, level: "Level 1", at: units.m(1.2), thickness: units.mm(100), classes: [6] });
    expect(buildingOnly).toMatchObject({ classes: [6], reason: null });
    expect(buildingOnly.pointClasses?.every((c) => c === 6)).toBe(true);
    const walls = building.fitWalls(ctx, buildingOnly);
    expect(walls).toHaveLength(6);
    // The same filter on the fit, over the unfiltered cut, gives the same walls.
    expect(building.fitWalls(ctx, all, { classes: [6] })).toEqual(walls);
    // Nothing south of the room's outer face (y 92 m less 100 mm) survives the filter.
    expect(walls.every((w) => units.in_(w.from.y, "mm") > 91800 && units.in_(w.to.y, "mm") > 91800)).toBe(true);
  });
});

it("fits the ground plane from ground points only", async () => {
  await run([classified], (ctx) => {
    const planes = building.fitHorizontalPlanes(ctx, { link: LINK, level: "Level 1" });
    expect(planes.map((p) => p.elevationMm)).toEqual([0, 2700]);
    const ground = building.fitHorizontalPlanes(ctx, { link: LINK, level: "Level 1", classes: [2] });
    expect(ground.map((p) => p.elevationMm)).toEqual([0]);
    expect(ground[0]!.pointCount).toBeLessThanOrEqual(building.scanClasses(ctx, { link: LINK, classes: [2] }).samplePoints);
  });
});

it("gives an empty result and its reason for a class the scan lacks, never an error", async () => {
  await run([classified], (ctx) => {
    const water = building.scanSlice(ctx, { link: LINK, at: units.m(1.2), classes: [9] });
    expect(water).toMatchObject({ count: 0, xyMm: [], classes: [9] });
    expect(water.reason).toMatch(/holds no point of class 9 water\. It holds 2 ground \(\d+ points\), 4 medium vegetation/);
    expect(building.fitWalls(ctx, water)).toEqual([]);
    expect(building.fitHorizontalPlanes(ctx, { link: LINK, classes: [9] })).toEqual([]);
    expect(building.scanClasses(ctx, { link: LINK, classes: [9] }).reason).toBe(water.reason);
    // Ground is held, but none of it lies in a cut at 1.2 m.
    const ground = building.scanSlice(ctx, { link: LINK, at: units.m(1.2), thickness: units.mm(100), classes: [2] });
    expect(ground.count).toBe(0);
    expect(ground.reason).toBe("No point of class 2 ground lies within 50 mm of 1200 mm.");
  });
});

it("says a cloud without point classes has none, and filters nothing from it", async () => {
  const { classes: _c, classCounts: _n, ...rest } = showcaseScanCloud();
  const unclassified: ScanCloud = rest;
  await run([unclassified], (ctx) => {
    const link = unclassified.linkId;
    expect(building.scanClasses(ctx, { link })).toMatchObject({ classified: false, held: [], samplePoints: unclassified.points.length / 3 });
    const cut = building.scanSlice(ctx, { link, at: units.m(1.2), classes: [6] });
    expect(cut).toMatchObject({ count: 0, xyMm: [], reason: `Point cloud ${link} carries no point classes, so no point is of class 6 building.` });
    const plain = building.scanSlice(ctx, { link, at: units.m(1.2) });
    expect(plain.pointClasses).toBeUndefined();
    expect(plain.count).toBeGreaterThan(0);
    expect(building.fitWalls(ctx, plain, { classes: [6] })).toEqual([]);
    expect(building.fitHorizontalPlanes(ctx, { link, classes: [6] })).toEqual([]);
  });
});

it("refuses a filter that isn't a list of class codes", async () => {
  for (const classes of [[], [256], [6, 6], [1.5]]) {
    await expect(run([classified], (ctx) => { building.scanSlice(ctx, { link: LINK, at: units.m(1.2), classes }); })).rejects.toThrow(/building\.scanSlice: /);
  }
  await expect(run([classified], (ctx) => { building.fitHorizontalPlanes(ctx, { link: LINK, classes: [300] }); })).rejects.toThrow(/not a class code/);
  await expect(run([classified], (ctx) => { building.scanClasses(ctx, { link: LINK, classes: [] }); })).rejects.toThrow(/Name 1 to 32 point classes/);
});

it("checks point classes where the host's sample comes in", () => {
  const slice = sliceModel(model(), { levels: true, pointClouds: true }, [], SERVER_FEATURES, {}, { pointClouds: [classified] });
  expect(modelSliceSchema.parse(slice).pointClouds?.[0]?.classes).toEqual(classified.classes);
  const bad = (patch: Partial<ScanCloud>) => modelSliceSchema.safeParse({ ...slice, pointClouds: [{ ...classified, ...patch }] }).success;
  expect(bad({ classes: classified.classes!.slice(1) })).toBe(false);
  expect(bad({ classes: classified.classes!.map(() => 256) })).toBe(false);
  expect(bad({ classCounts: undefined })).toBe(false);
  expect(bad({ classCounts: [{ code: -1, points: 1 }] })).toBe(false);
});
