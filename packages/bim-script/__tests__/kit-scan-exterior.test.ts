/**
 * @jest-environment node
 *
 * #5279 slice 7: `building.fitWalls` with `exterior: { outline, thickness }`. The Showcase's synthetic room scan cut at
 * 1.2 m and kept inside the room, as a scanner standing there sees it: the facades' inner faces only.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { showcaseScanCloud } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asRevision, executeCommand, fitWallCandidates, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, modelSliceSchema, runScript, sliceModel, units, type ScanSlice, type ScriptContext, type ScriptOutput } from "../src";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);
const cloud = showcaseScanCloud();

function model(): ModelState {
  const empty: ModelState = { modelId: "scan-exterior", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const made = withFeatures(() => executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }));
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

async function run(body: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: { levels: true, pointClouds: true }, parameters: {}, run: (ctx) => { body(ctx); ctx.report("checked", true); } });
  const slice = modelSliceSchema.parse(sliceModel(model(), script.manifest.reads, [], SERVER_FEATURES, {}, { pointClouds: [cloud] }));
  return (await withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:scan-exterior" }))) as ScriptOutput;
}

/** The room's inner faces in model metres, after the link's stated placement. */
const OUTLINE = [[-59.9, 92.1], [-54.1, 92.1], [-54.1, 95.9], [-59.9, 95.9]].map(([x, y]) => ({ x: units.m(x!), y: units.m(y!) }));

function cutAt(ctx: ScriptContext): ScanSlice {
  return building.scanSlice(ctx, { link: "showcase-scan", level: "Level 1", at: units.m(1.2), thickness: units.mm(100) });
}

/** The cut's points inside the outline and 50 mm past it. */
function fromInside(cut: ScanSlice): ScanSlice {
  const xy: number[] = [];
  for (let i = 0; i + 1 < cut.xyMm.length; i += 2) {
    const x = cut.xyMm[i]!; const y = cut.xyMm[i + 1]!;
    if (x >= -59950 && x <= -54050 && y >= 92050 && y <= 95950) xy.push(x, y);
  }
  return { ...cut, xyMm: xy, count: xy.length / 2 };
}

const mm = (m: Parameters<typeof units.in_>[0] | null) => (m === null ? null : Math.round(units.in_(m, "mm")));

it("without exterior gives exactly what it gave before, key for key", async () => {
  await run((ctx) => {
    for (const cut of [cutAt(ctx), fromInside(cutAt(ctx))]) {
      const plain = building.fitWalls(ctx, cut);
      expect(JSON.stringify(building.fitWalls(ctx, cut, {}))).toBe(JSON.stringify(plain));
      expect(JSON.stringify(building.fitWalls(ctx, cut, { exterior: undefined }))).toBe(JSON.stringify(plain));
      const kernel = fitWallCandidates({ atMm: cut.atMm, thicknessMm: cut.thicknessMm, xy: cut.xyMm });
      expect(plain).toHaveLength(kernel.length);
      for (const c of plain) expect(Object.keys(c)).toEqual(["from", "to", "thickness", "lengthMm", "faces", "residualMm", "confidence", "pointCount"]);
    }
  });
});

it("turns each one-face facade into a two-face exterior wall of the stated thickness, outward, and leaves the partition", async () => {
  await run((ctx) => {
    const cut = fromInside(cutAt(ctx));
    const plain = building.fitWalls(ctx, cut);
    expect(plain.map((c) => c.faces).sort()).toEqual([1, 1, 1, 1, 2, 2]);
    const walls = building.fitWalls(ctx, cut, { exterior: { outline: OUTLINE, thickness: units.mm(200) } });
    expect(walls).toHaveLength(plain.length);
    const ext = walls.filter((c) => c.exterior);
    expect(ext).toHaveLength(4);
    for (const c of ext) {
      expect(c).toMatchObject({ faces: 2, exterior: true, thicknessSource: "stated" });
      expect(mm(c.thickness)).toBe(200);
      expect(Math.abs(c.outlineOffsetMm!)).toBeLessThan(15);
    }
    // The south wall's centre line is 100 mm outside its inner face at y = 92.1 m: on the room's real centre line.
    const south = ext.find((c) => mm(c.from.y)! < 93000)!;
    expect(mm(south.from.y)).toBeGreaterThan(91990);
    expect(mm(south.from.y)).toBeLessThan(92010);
    // The partition's two halves, both faces seen, come back as they were.
    walls.forEach((c, i) => {
      if (plain[i]!.faces === 2) expect(c).toEqual(plain[i]);
    });
  });
});

it("refuses an outline or thickness it can't use, naming the option", async () => {
  const bad = async (exterior: unknown, pattern: RegExp) => {
    await expect(run((ctx) => { building.fitWalls(ctx, fromInside(cutAt(ctx)), { exterior } as never); })).rejects.toThrow(pattern);
  };
  await bad({ outline: OUTLINE }, /exterior\.thickness is the thickness the person states/);
  await bad({ outline: OUTLINE.slice(0, 2), thickness: units.mm(200) }, /three corners/);
  await bad({ outline: OUTLINE, thickness: units.mm(200), tolerence: units.mm(50) }, /tolerence/);
  await bad({ outline: OUTLINE, thickness: 200 }, /exterior\.thickness is a length/);
  await bad({ outline: [OUTLINE[0], OUTLINE[2], OUTLINE[1], OUTLINE[3]], thickness: units.mm(200) }, /crosses itself/);
  await bad("300 mm", /exterior takes \{ outline, thickness \}/);
});
