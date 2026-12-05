/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE, asElementId, asRevision, executeCommand, type AssetDesignBasis, type Command, type ModelState, withUpgradePolicy } from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { building, defineScript, runScript, sliceModel } from "../src";

const PIN = `sha256:${"5".repeat(64)}`;
const specified = { state: "specified", basis: PIN } as const;
const levelId = "synthetic-envelope-level";

const marks = (axis: string, values: readonly number[]) => values.map((at, i) => ({ id: `${axis}${i}`, label: `${axis.toUpperCase()}-${i}`, at }));
const ring = (...corners: readonly (readonly [string, string])[]) => corners.map(([x, y]) => ({ x, y }));
const shape = (key: string, unit: "m" | "ft", x: readonly number[], y: readonly number[]): AssetDesignBasis => ({
  assetId: key, name: "Synthetic envelope model", unit, revision: "r1", datum: { mode: "local" },
  grid: { x: marks("x", x), y: marks("y", y) },
  zones: [{ id: "study", label: "Site study extent", reference: specified, x0: "x0", x1: "x3", y0: "y0", y1: "y3", floor: 0, top: 3 }],
  members: [],
  sections: [{ id: "cut-x", axis: "x", station: "x1" }, { id: "cut-y", axis: "y", station: "y2" }, { id: "cut-y-low", axis: "y", station: "y1" }],
});
const cropL = ring(["x0", "y0"], ["x3", "y0"], ["x3", "y3"], ["x2", "y3"], ["x2", "y2"], ["x0", "y2"]);
const metric: AssetDesignBasis = {
  ...shape("metric-hall", "m", [0, 4, 8, 12], [0, 5, 10, 14]),
  envelopes: [
    { id: "deck", label: "Notched floor", surface: "floor", outline: cropL, top: 0.1, thickness: 0.15, reference: specified },
    { id: "canopy", label: "Triangular shed panel", surface: "shed_cover", outline: ring(["x0", "y0"], ["x3", "y0"], ["x3", "y2"]),
      underside: 4, thickness: 0.2, grade: { axis: "x", toward: "positive", rise: 0.05 }, reference: specified },
    { id: "notched-cover", label: "Concave cover study", surface: "flat_cover", outline: cropL, underside: 5, thickness: 0.2, reference: specified },
  ],
};
const imperial: AssetDesignBasis = {
  ...shape("imperial-depot", "ft", [56, 76, 106, 115], [0, 24, 41, 52]),
  envelopes: [
    { id: "deck", label: "Two-wing court", surface: "floor",
      outline: ring(["x0", "y0"], ["x3", "y0"], ["x3", "y3"], ["x2", "y3"], ["x2", "y1"], ["x1", "y1"], ["x1", "y3"], ["x0", "y3"]),
      top: -0.25, thickness: 0.5, reference: specified },
    { id: "canopy", label: "Skew shed roof", surface: "shed_cover", outline: ring(["x0", "y0"], ["x3", "y0"], ["x3", "y3"], ["x1", "y3"]),
      underside: 14, thickness: 0.75, grade: { axis: "y", toward: "negative", rise: 0.08 }, reference: specified },
    { id: "junction", label: "Unresolved roof junction", surface: "multi_plane_cover", outline: ring(["x0", "y0"], ["x1", "y0"], ["x1", "y2"]),
      reference: specified, why: "Valley lines await source confirmation" },
  ],
};

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}
const base = () => apply({ modelId: "asset-envelope-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
  { type: "create_level", levelId, name: "Synthetic floor datum", elevationMm: 914.4 });

async function native(basis: AssetDesignBasis, reviewed = building.previewAssetBasis(basis).sha256) {
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: ["grid", "slab", "architecture.roof", "part", "part_type"] }, parameters: {},
    run(ctx) { ctx.report("Native candidate artifacts", building.placeAssetBasis(ctx, basis, { level: levelId, reviewedSha256: reviewed })); },
  });
  const start = base();
  const result = await runScript(script, { slice: sliceModel(start, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE]), values: {}, scriptHash: PIN });
  if (result.kind !== "edits") throw new Error("expected editable candidates");
  expect(Object.values(start.elements).filter((el) => el.kind === "slab")).toHaveLength(0);
  return result.batches.reduce((model, cmd) => apply(model, cmd), start);
}

type P3 = readonly [number, number, number];
const body = (model: ModelState, id: string) => {
  const output = extractExportScene(model, { kind: "elements", ids: [asElementId(id)] }, { centerAtOrigin: false });
  expect(output.nodes).toHaveLength(1);
  const node = output.nodes[0]!, coords: P3[] = [];
  for (let i = 0; i < node.positions.length; i += 3) coords.push([node.positions[i]!, node.positions[i + 1]!, node.positions[i + 2]!]);
  const triangles: [P3, P3, P3][] = [];
  for (let i = 0; i < node.indices.length; i += 3) triangles.push([coords[node.indices[i]!]!, coords[node.indices[i + 1]!]!, coords[node.indices[i + 2]!]!]);
  return { coords, triangles };
};
function planArea(triangles: readonly (readonly [P3, P3, P3])[]): number {
  return triangles.reduce((doubleFaces, [a, b, c]) => doubleFaces + Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])), 0) / 4;
}
function cutGeometry(triangles: readonly (readonly [P3, P3, P3])[], axis: 0 | 1, station: number) {
  const along = axis === 0 ? 1 : 0;
  const hits = triangles.flatMap((tri) => {
    const points = tri.flatMap((a, i) => {
      const b = tri[(i + 1) % tri.length]!;
      if ((a[axis] < station) === (b[axis] < station) || a[axis] === b[axis]) return [];
      const t = (station - a[axis]) / (b[axis] - a[axis]);
      return [{ along: a[along] + t * (b[along] - a[along]), z: a[2] + t * (b[2] - a[2]) }];
    });
    return points.length === 2 ? [{ points, from: Math.min(...points.map((p) => p.along)), to: Math.max(...points.map((p) => p.along)) }] : [];
  });
  const intervals: [number, number][] = [];
  for (const hit of hits.sort((a, b) => a.from - b.from)) {
    const last = intervals.at(-1);
    if (last && last[1] + 0.002 >= hit.from) last[1] = Math.max(last[1], hit.to);
    else intervals.push([hit.from, hit.to]);
  }
  const zs = hits.flatMap((hit) => hit.points.map((p) => p.z));
  return { intervals, bottom: Math.min(...zs), top: Math.max(...zs) };
}
const close = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThan(0.003);
const closeIntervals = (measured: readonly (readonly [number, number])[], expected: readonly (readonly [number, number])[]) => {
  expect(measured).toHaveLength(expected.length);
  for (const [i, [a, b]] of expected.entries()) { close(measured[i]![0], a); close(measured[i]![1], b); }
};

it("proves an L-shaped metric floor and a triangular roof on the exported native geometry at a nonzero model level", async () => {
  const model = await native(metric);
  const deck = body(model, "metric-hall-envelope-deck"), roof = body(model, "metric-hall-envelope-canopy");
  close(planArea(deck.triangles) / 1e6, 12 * 10 + 4 * 4);
  close(planArea(roof.triangles) / 1e6, 12 * 10 / 2);
  const deckCut = cutGeometry(deck.triangles, 0, 4000), roofCut = cutGeometry(roof.triangles, 0, 4000);
  closeIntervals(deckCut.intervals, [[0, 10000]]);
  closeIntervals(roofCut.intervals, [[0, 10000 / 3]]);
  close(deckCut.bottom, -50); close(deckCut.top, 100);
  close(roofCut.bottom, 4200); close(roofCut.top, 4400);
  const farRoof = cutGeometry(roof.triangles, 0, 10000);
  close((farRoof.bottom - roofCut.bottom) / 6, 50); // 50 mm per metre
  expect(model.elements["metric-hall-envelope-notched-cover"]).toBeUndefined();
  const cut = building.previewAssetBasis(metric).sections[0]?.envelopeCuts;
  expect(cut).toContainEqual({ envelopeId: "metric-hall-envelope-canopy", unavailable: null,
    from: { alongMm: 0, height: { bottomMm: 4200, topMm: 4400 } },
    to: { alongMm: 3333.3333333, height: { bottomMm: 4200, topMm: 4400 } } });
  expect(cut).toContainEqual(expect.objectContaining({ envelopeId: "metric-hall-envelope-notched-cover", unavailable: "concave_cover",
    to: { alongMm: 10000, height: null } }));
});

it("proves foot-source model units, a two-interval native floor section and a reversed graded canopy", async () => {
  const ft = 304.8; // independently declared physical unit conversion
  const model = await native(imperial);
  const deck = body(model, "imperial-depot-envelope-deck"), roof = body(model, "imperial-depot-envelope-canopy");
  close(planArea(deck.triangles) / (ft * ft), 59 * 52 - 30 * 28);
  close(planArea(roof.triangles) / (ft * ft), (59 + 39) * 52 / 2);
  const deckCut = cutGeometry(deck.triangles, 1, 41 * ft), roofCut = cutGeometry(roof.triangles, 1, 41 * ft);
  closeIntervals(deckCut.intervals, [[56 * ft, 76 * ft], [106 * ft, 115 * ft]]);
  closeIntervals(roofCut.intervals, [[(56 + 20 * 41 / 52) * ft, 115 * ft]]);
  close(deckCut.bottom, -0.75 * ft); close(deckCut.top, -0.25 * ft);
  close(roofCut.bottom, (14 + (52 - 41) * 0.08) * ft);
  close(roofCut.top - roofCut.bottom, 0.75 * ft);
  const lowerStation = cutGeometry(roof.triangles, 1, 24 * ft);
  close((roofCut.bottom - lowerStation.bottom) / ((41 - 24) * ft), -0.08);
  expect(model.elements["imperial-depot-envelope-junction"]).toBeUndefined();
  const cut = building.previewAssetBasis(imperial).sections[1]?.envelopeCuts?.filter((row) => row.envelopeId === "imperial-depot-envelope-deck");
  expect(cut?.map((row) => [row.from.alongMm, row.to.alongMm])).toEqual([[17068.8, 23164.8], [32308.8, 35052]]);
});

it("regenerates one changed floor without modifying ids or bytes of unrelated native grids and roof", async () => {
  const revised = { ...metric, revision: "r2", envelopes: metric.envelopes?.map((row) => row.surface === "floor" ? { ...row, thickness: 0.18 } : row) };
  const old = await native(metric), newModel = await native(revised);
  expect(Object.keys(newModel.elements)).toEqual(Object.keys(old.elements));
  const affected = Object.keys(old.elements).filter((id) => JSON.stringify(old.elements[id]) !== JSON.stringify(newModel.elements[id]));
  expect(affected).toEqual(["metric-hall-envelope-deck"]);
  expect(body(newModel, "metric-hall-envelope-canopy")).toEqual(body(old, "metric-hall-envelope-canopy"));
  const oldFloor = cutGeometry(body(old, "metric-hall-envelope-deck").triangles, 0, 4000);
  const newFloor = cutGeometry(body(newModel, "metric-hall-envelope-deck").triangles, 0, 4000);
  close(oldFloor.top, newFloor.top); close(oldFloor.bottom - newFloor.bottom, 30);
  const change = building.compareAssetBases(metric, revised);
  expect(change.changed).toContain("metric-hall-envelope-deck");
  expect(change.changed).toContain("metric-hall-section-cut-x");
  expect(change.unchanged).toEqual(expect.arrayContaining(["metric-hall-axis-x-x1", "metric-hall-envelope-canopy"]));
  await expect(native(revised, building.previewAssetBasis(metric).sha256)).rejects.toThrow(/changed since review/u);
});

it("does not invent a provisional floor or turn an invalid loop into a hull", async () => {
  const rows = metric.envelopes!;
  const provisional = { ...metric, envelopes: [{ ...rows[0]!, reference: { state: "provisional", why: "Waiting for a thickness confirmation" } } as const] };
  expect(building.previewAssetBasis(provisional).envelopes?.[0]).toMatchObject({ native: null, unavailable: "provisional" });
  expect((await native(provisional)).elements["metric-hall-envelope-deck"]).toBeUndefined();
  const crossed = ring(["x0", "y0"], ["x3", "y3"], ["x0", "y3"], ["x2", "y0"]);
  expect(() => building.previewAssetBasis({ ...metric, envelopes: [{ ...rows[0]!, outline: crossed }] })).toThrow(/crosses or touches itself/u);
  const repeated = [...cropL, cropL[0]!];
  expect(() => building.previewAssetBasis({ ...metric, envelopes: [{ ...rows[0]!, outline: repeated }] })).toThrow(/repeats a grid corner/u);
});

it("places a convex flat cover at its declared underside without inventing a grade", async () => {
  const basis: AssetDesignBasis = { ...metric, envelopes: [
    { id: "flat", label: "Synthetic flat panel", surface: "flat_cover",
      outline: ring(["x3", "y2"], ["x3", "y0"], ["x0", "y0"]), underside: 2, thickness: 0.1, reference: specified },
  ] };
  const model = await native(basis);
  const roof = body(model, "metric-hall-envelope-flat");
  const section = cutGeometry(roof.triangles, 0, 4000);
  closeIntervals(section.intervals, [[0, 10000 / 3]]);
  close(section.bottom, 2000); close(section.top, 2100);
  const other = cutGeometry(roof.triangles, 0, 10000);
  close(other.bottom, section.bottom); close(other.top, section.top);
});
