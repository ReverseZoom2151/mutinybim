/**
 * @jest-environment node
 *
 * #5279 slice 5: building.fitStoreys on a linked synthetic two-storey scan (written with writeLas12) and on the
 * Showcase's one-room scan. Read-only, stated thicknesses required, refusals named.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { showcaseScanCloud, syntheticTwoStoreyPoints } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asRevision, readScanCloud, withUpgradePolicy, writeLas12, type ModelState, type ScanCloud } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, SERVER_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, modelSliceSchema, runScript, sliceModel, units, type ScriptOutput, type StoreysReport } from "../src";

installFirstPartyAddOns();

const allFeatures = [...new Set([...SERVER_FEATURES, ...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];
const features = new Set<string>(allFeatures);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);

const twoStoreys: ScanCloud = readScanCloud(writeLas12(syntheticTwoStoreyPoints()), {
  id: "two-storeys", label: "two-storeys", digest: `sha384:${"c".repeat(96)}`, format: "las", units: "m", basis: { kind: "file_origin" }, synthetic: true,
});
const model: ModelState = { modelId: "scan-storeys", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(clouds: readonly ScanCloud[], body: Parameters<typeof defineScript>[0]["run"]) {
  const script = defineScript({ kind: "layout", reads: { levels: true, pointClouds: true }, parameters: {}, run: body });
  const slice = modelSliceSchema.parse(sliceModel(model, script.manifest.reads, [], allFeatures, {}, { pointClouds: clouds }));
  return (await withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:scan-storeys" }))) as ScriptOutput;
}
const reported = (output: ScriptOutput) => (output as { report?: { value: unknown }[] }).report?.[0]?.value as StoreysReport;
const STATED = { bottomSlabThickness: units.mm(300), topSlabThickness: units.mm(400) };

describe("building.fitStoreys", () => {
  it("proposes two storeys with levels and wall base and height, with no edits", async () => {
    const output = await run([twoStoreys], (ctx) => ctx.report("fit", building.fitStoreys(ctx, { link: "two-storeys", ...STATED })));
    expect(output.kind === "edits" ? output.batches : []).toHaveLength(0);
    const fit = reported(output);
    if (fit.status !== "fitted") throw new Error(fit.detail);
    expect(fit.slabs.map((s) => s.thicknessFrom)).toEqual(["stated_bottom", "paired", "stated_top"]);
    expect(fit.slabs[1]?.thicknessMm).toBeGreaterThan(240);
    expect(fit.slabs[1]?.thicknessMm).toBeLessThan(260);
    expect(fit.storeys.map((t) => t.elevationMm)).toEqual([expect.closeTo(0, -1), expect.closeTo(3050, -1)]);
    expect(fit.storeys[0]).toMatchObject({ wallBaseMm: fit.slabs[0]?.bottomMm, wallHeightMm: (fit.slabs[1]?.topMm ?? 0) - (fit.slabs[0]?.bottomMm ?? 0) });
    expect(fit.slabs[0]?.outline[0]?.x.kind).toBe("length");
  });

  it("refuses the Showcase's room scan, whose walls hold as many points as its floor", async () => {
    const fit = reported(await run([showcaseScanCloud()], (ctx) => ctx.report("fit", building.fitStoreys(ctx, { link: "showcase-scan", ...STATED }))));
    expect(fit).toMatchObject({ status: "refused", reason: "no_horizontal_surface", link: "showcase-scan" });
  });

  it("returns a named refusal for a single plane", async () => {
    const floorOnly = readScanCloud(writeLas12(syntheticTwoStoreyPoints().filter(([, , z]) => z < 0.05)), {
      id: "floor", label: "floor", digest: `sha384:${"d".repeat(96)}`, format: "las", units: "m", basis: { kind: "file_origin" }, synthetic: true,
    });
    const fit = reported(await run([floorOnly], (ctx) => ctx.report("fit", building.fitStoreys(ctx, { link: "floor", ...STATED }))));
    expect(fit).toMatchObject({ status: "refused", reason: "single_plane", link: "floor" });
  });

  it("requires the stated thicknesses and known options", async () => {
    await expect(run([twoStoreys], (ctx) => { building.fitStoreys(ctx, { link: "two-storeys", bottomSlabThickness: units.mm(300) } as never); })).rejects.toThrow(/bottomSlabThickness and topSlabThickness/);
    await expect(run([twoStoreys], (ctx) => { building.fitStoreys(ctx, { link: "two-storeys", ...STATED, bins: 3 } as never); })).rejects.toThrow(/bins/);
    await expect(run([twoStoreys], (ctx) => { building.fitStoreys(ctx, { link: "two-storeys", ...STATED, topSlabThickness: units.mm(0) }); })).rejects.toThrow(/top slab/);
  });
});
