/**
 * @jest-environment node
 *
 * #5279 slice 4: `building.fitHorizontalPlanes` with `outline: "raster"` keeps an L-shaped slab's inside corner and
 * leaves the default convex outline as it was.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, readScanCloud, withUpgradePolicy, writeLas12, type ModelState, type ScanCloud, type ScanLink } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, SERVER_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, modelSliceSchema, runScript, sliceModel, units, type HorizontalPlaneCandidate, type ScriptOutput } from "../src";

installFirstPartyAddOns();

const allFeatures = [...new Set([...SERVER_FEATURES, ...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
const features = new Set<string>(allFeatures);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);

/** An L of 10 m by 10 m less its north-east 5 m by 5 m quarter (75 m²), floor at 0 and ceiling at 3 m, 200 mm grid. */
function lCloud(): ScanCloud {
  const pts: [number, number, number][] = [];
  for (const z of [0, 3]) {
    for (let x = 0; x <= 10 + 1e-9; x += 0.2) {
      for (let y = 0; y <= 10 + 1e-9; y += 0.2) {
        if (x > 5 + 1e-9 && y > 5 + 1e-9) continue;
        pts.push([x, y, z]);
      }
    }
  }
  const link: ScanLink = {
    id: "l-scan", label: "Synthetic L-shaped floor and ceiling", digest: `sha384:${"d".repeat(96)}`,
    format: "las", units: "m", basis: { kind: "file_origin" }, synthetic: true,
  };
  return readScanCloud(writeLas12(pts), link);
}

function makeModel(): ModelState {
  const empty: ModelState = { modelId: "scan-outline", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const l1 = withFeatures(() => executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }));
  if (!l1.ok) throw new Error(l1.error.message);
  return l1.model;
}

async function run(body: Parameters<typeof defineScript>[0]["run"]): Promise<ScriptOutput> {
  const script = defineScript({ kind: "layout", reads: { levels: true, pointClouds: true }, parameters: {}, run: body });
  const slice = modelSliceSchema.parse(sliceModel(makeModel(), script.manifest.reads, [], allFeatures, {}, { pointClouds: [lCloud()] }));
  return (await withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:scan-outline" }))) as ScriptOutput;
}

const reported = (output: ScriptOutput) => (output as { report?: { value: unknown }[] }).report?.[0]?.value;

describe("building.fitHorizontalPlanes outline", () => {
  it("draws an L-shaped floor with its inside corner and places it as a floor", async () => {
    const output = await run((ctx) => {
      const convex = building.fitHorizontalPlanes(ctx, { link: "l-scan" });
      const same = building.fitHorizontalPlanes(ctx, { link: "l-scan", outline: "convex" });
      const raster = building.fitHorizontalPlanes(ctx, { link: "l-scan", outline: "raster", outlineCell: units.mm(100), outlineClosing: units.mm(500) });
      const floor = raster.find((p) => p.role === "floor")!;
      building.floor(ctx, { id: "scan-l-floor", level: "Level 1", points: floor.outline, thickness: units.mm(200) });
      ctx.report("planes", { convex, same, raster });
    });
    const { convex, same, raster } = reported(output) as Record<string, HorizontalPlaneCandidate[]>;
    expect(same).toEqual(convex);
    expect(raster!.map((p) => p.role)).toEqual(["floor", "ceiling"]);
    for (const [c, r] of convex!.map((c, i) => [c, raster![i]!] as const)) {
      expect(c.outlineMm.length).toBeLessThan(r.outlineMm.length);
      expect(c.areaMm2).toBeGreaterThan(85_000_000);
      expect(r.outlineMm).toHaveLength(6);
      expect(Math.abs(r.areaMm2 - 75_000_000) / 75_000_000).toBeLessThan(0.03);
    }
    expect(output.kind).toBe("edits");
  });

  it("refuses an unknown outline, and raster settings without the raster outline", async () => {
    await expect(run((ctx) => { building.fitHorizontalPlanes(ctx, { link: "l-scan", outline: "alpha" as "raster" }); })).rejects.toThrow(/"convex" or "raster"/);
    await expect(run((ctx) => { building.fitHorizontalPlanes(ctx, { link: "l-scan", outlineCell: units.mm(100) }); })).rejects.toThrow(/only with outline: "raster"/);
    await expect(run((ctx) => { building.fitHorizontalPlanes(ctx, { link: "l-scan", outline: "raster", outlineCell: units.mm(1) }); })).rejects.toThrow(/at least 10 mm/);
  });
});
