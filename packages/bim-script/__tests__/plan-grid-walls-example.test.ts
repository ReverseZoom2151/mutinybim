/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { PackSet } from "@permitzip/bim-kernel/packs";
import { installedFirstPartyPacks } from "@permitzip/bim-pack";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/plan-grid-walls";
import { building, defineScript, runScript, sliceModel, units } from "../src";

const packs = PackSet.create([...installedFirstPartyPacks()]);
const empty: ModelState = { modelId: "plan-grid", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: ReturnType<typeof defineScript>, values: Record<string, unknown> = {}) {
  const out = await runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], SERVER_FEATURES), values: values as never, scriptHash: "plan-grid-test", packs });
  if (out.kind !== "edits") throw new Error(out.kind);
  return out;
}
const reportOf = (out: Awaited<ReturnType<typeof run>>, label: string) => (out.report ?? []).find((r) => r.label === label)?.value;

/** A one-off script that traces `spec` and reports the result, or the refusal. */
function tracer(spec: unknown) {
  return defineScript({
    kind: "layout",
    reads: {},
    parameters: {},
    run(ctx) {
      ctx.report("trace", building.tracePlanGrid(ctx, spec as Parameters<typeof building.tracePlanGrid>[1]) as never);
    },
  });
}

describe("plan-grid-walls example", () => {
  it("places six walls with their windows and doors, meeting at four L, four T and one X junction", async () => {
    const result = await run(example, { place: true });
    const commands = result.batches.flatMap((b) => b.commands);
    const walls = commands.filter((c) => c.type === "create_elements") as unknown as { idPrefix: string; kind: string; points: { x: number; y: number }[]; size: { thicknessMm: number } }[];
    const hosted = commands.filter((c) => c.type === "create_hosted") as unknown as { hostId: string; openingType: string; s: number; size: { widthMm: number } }[];
    expect(walls.map((w) => w.idPrefix)).toEqual(["plan-grid-w1", "plan-grid-w2", "plan-grid-w3", "plan-grid-w4", "plan-grid-w5", "plan-grid-w6"]);
    expect(walls.every((w) => w.kind === "wall" && w.size.thicknessMm === 200)).toBe(true);
    // The top wall runs between the corner cells' centres, 100 mm in from the grid's edge at (200 m, 200 m).
    expect(walls[0]!.points).toEqual([{ x: 200100, y: 203900 }, { x: 205900, y: 203900 }]);
    expect(hosted.filter((h) => h.openingType === "door")).toHaveLength(3);
    expect(hosted.filter((h) => h.openingType === "window").map((h) => [h.hostId, h.s, h.size.widthMm])).toEqual([["plan-grid-w1-1", 1200, 1000], ["plan-grid-w1-1", 4400, 1000]]);
    const junctions = reportOf(result, "Junctions") as { kind: string }[];
    expect(junctions.map((j) => j.kind).sort()).toEqual(["L", "L", "L", "L", "T", "T", "T", "T", "X"]);
    const traced = reportOf(result, "Traced walls") as { class: string; lengthMm: number; thicknessMm: number }[];
    expect(traced.filter((w) => w.class === "shear")).toHaveLength(3);
    // The outer walls meet on the corner cells' centres: 29 cells of 200 mm along x, 19 along y.
    expect(traced.map((w) => w.lengthMm).sort((a, b) => a - b)).toEqual([3800, 3800, 3800, 5800, 5800, 5800]);
    for (const w of traced) expect(w.thicknessMm).toBe(200);
  });
});

describe("building.tracePlanGrid", () => {
  it("reads number cells the same as character rows", async () => {
    const rows = ["........", "SSSSSSSS", "........"];
    const a = reportOf(await run(tracer({ rows, cell: units.mm(100) })), "trace");
    const b = reportOf(await run(tracer({ cells: [0, 0, 0, 0, 0, 0, 0, 0, 2, 2, 2, 2, 2, 2, 2, 2, 0, 0, 0, 0, 0, 0, 0, 0], width: 8, height: 3, cell: units.mm(100) })), "trace");
    expect(a).toEqual(b);
    expect((a as { walls: { wallClass: string; lengthMm: number }[] }).walls).toMatchObject([{ wallClass: "shear", lengthMm: 800 }]);
  });

  it("takes a legend of its own", async () => {
    const r = reportOf(await run(tracer({ rows: ["00000", "11111", "00000"], legend: { "0": "empty", "1": "infill" }, cell: units.mm(50) })), "trace");
    expect((r as { walls: unknown[] }).walls).toHaveLength(1);
  });

  it.each([
    [{ rows: ["..", "..."], cell: units.mm(10) }, /row 2 has 3 cells; the first row has 2/],
    [{ rows: ["..X"], cell: units.mm(10) }, /column 3 is "X", which the legend doesn't name/],
    [{ rows: [".."], legend: { ".": "wall" }, cell: units.mm(10) }, /grid's legend/],
    [{ cells: [0, 9], width: 2, height: 1, cell: units.mm(10) }, /class code is 0 to 4/],
    [{ cells: [0, 0, 0], width: 2, height: 2, cell: units.mm(10) }, /2 by 2 grid has 4 cells, not 3/],
    [{ rows: [".."], cells: [0, 0], width: 2, height: 1, cell: units.mm(10) }, /not both or neither/],
    [{ rows: [".."], cell: 10 }, /cell is a length/],
    [{ rows: [".."], cell: units.mm(10), scale: 2 }, /scale/],
  ])("refuses a grid it can't read: %#", async (spec, message) => {
    await expect(run(tracer(spec))).rejects.toThrow(message);
  });
});
