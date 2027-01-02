/**
 * @jest-environment node
 *
 * #5279 slice 6: building.joinWallCandidates joins the candidates building.fitWalls returns, in a script run,
 * and its result goes straight into building.wall.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { showcaseScanCloud } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type ModelState, type ScanCloud } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, SERVER_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, modelSliceSchema, runScript, sliceModel, units, type JoinWallCandidatesReport, type ScriptOutput, type WallCandidate } from "../src";

installFirstPartyAddOns();

const allFeatures = [...new Set([...SERVER_FEATURES, ...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
const features = new Set<string>(allFeatures);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);

function makeModel(): ModelState {
  const empty: ModelState = { modelId: "scan-join", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const l1 = withFeatures(() => executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }));
  if (!l1.ok) throw new Error(l1.error.message);
  return l1.model;
}

async function run(clouds: readonly ScanCloud[], body: Parameters<typeof defineScript>[0]["run"]) {
  const script = defineScript({ kind: "layout", reads: { levels: true, pointClouds: true }, parameters: {}, run: body });
  const slice = modelSliceSchema.parse(sliceModel(makeModel(), script.manifest.reads, [], allFeatures, {}, { pointClouds: clouds }));
  return (await withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:scan-join" }))) as ScriptOutput;
}

const mm = (v: number) => units.mm(v);
const candidate = (x0: number, y0: number, x1: number, y1: number, t: number | null = 200): WallCandidate => ({
  from: { x: mm(x0), y: mm(y0) }, to: { x: mm(x1), y: mm(y1) }, thickness: t === null ? null : mm(t),
  lengthMm: Math.hypot(x1 - x0, y1 - y0), faces: t === null ? 1 : 2, residualMm: 2, confidence: 0.8, pointCount: 50,
});

describe("building.joinWallCandidates", () => {
  it("joins the Showcase room's fitted candidates and places them as joined walls", async () => {
    const output = await run([showcaseScanCloud()], (ctx) => {
      const cut = building.scanSlice(ctx, { link: "showcase-scan", level: "Level 1", at: units.m(1.2), thickness: units.mm(100) });
      const joined = building.joinWallCandidates(ctx, building.fitWalls(ctx, cut), { gap: units.m(1) });
      ctx.report("joined", joined);
      joined.walls.forEach((w, i) => building.wall(ctx, { id: `j-${i}`, level: "Level 1", from: w.from, to: w.to, thickness: w.thickness!, height: units.m(2.7) }));
    });
    const joined = output.report?.[0]?.value as JoinWallCandidatesReport;
    expect(joined.walls).toHaveLength(5);
    expect(joined.merged).toEqual([expect.objectContaining({ sources: [4, 5], gapsMm: [925] })]);
    expect(joined.junctions.map((j) => j.kind).sort()).toEqual(["L", "L", "L", "L", "T", "T"]);
    expect(joined.open).toEqual([]);
    expect(joined.tolerances).toEqual({ angleDeg: 3, lateralMm: 25, gapMm: 1000, snapMm: 200, extendMm: 500 });
    // The joined walls went into building.wall as they came out: five walls, the last one j-4.
    expect(output.kind).toBe("edits");
    expect(JSON.stringify(output)).toContain('"j-4"');
    expect(JSON.stringify(output)).not.toContain('"j-5"');
  });

  it("takes candidates in any length unit and reports in mm", async () => {
    const output = await run([], (ctx) => {
      const inMetres: WallCandidate = { ...candidate(0, 0, 0, 0), from: { x: units.m(0), y: units.m(0) }, to: { x: units.m(3), y: units.m(0) } };
      ctx.report("r", building.joinWallCandidates(ctx, [inMetres, candidate(3080, 80, 3080, 2000)]));
    });
    const r = output.report?.[0]?.value as JoinWallCandidatesReport;
    expect(r.junctions).toEqual([{ kind: "L", walls: [0, 1], at: { x: 3080, y: 0 } }]);
    expect(r.moved.map((m) => m.kind)).toEqual(["snap", "snap"]);
    expect(r.open).toHaveLength(2);
  });

  it("refuses unknown options, a bad angle and candidates that aren't fitWalls' shape", async () => {
    await expect(run([], (ctx) => { building.joinWallCandidates(ctx, [], { tolerance: mm(5) } as never); })).rejects.toThrow(/tolerance/);
    await expect(run([], (ctx) => { building.joinWallCandidates(ctx, [], { angle: 60 }); })).rejects.toThrow(/angle/);
    await expect(run([], (ctx) => { building.joinWallCandidates(ctx, [{ from: { x: mm(0), y: mm(0) } } as never]); })).rejects.toThrow(/from and to/);
    await expect(run([], (ctx) => { building.joinWallCandidates(ctx, [candidate(0, 0, 0, 0)]); })).rejects.toThrow(/shorter than 1 mm/);
  });
});
