/**
 * @jest-environment node
 *
 * IDEA-45: when a result changes between snapshots, rerun it with each group
 * of added elements taken out (in memory) and name the group responsible.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, runScript, sliceModel, units, type ScriptContext, type ScriptOutput } from "../src";

installFirstPartyAddOns();

const { ft, in: inch } = units;
const EMPTY: ModelState = { modelId: "which-changed", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(body: (ctx: ScriptContext) => void): Promise<ScriptOutput> {
  const script = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run: body });
  return runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "which-changed" });
}

const wall = (ctx: ScriptContext, level: string, x: number): string[] => [
  building.walls(ctx, { level, points: [{ x: ft(x), y: ft(0) }, { x: ft(x), y: ft(10) }], thickness: inch(6), height: ft(10) }).element(1),
];

const reported = (out: ScriptOutput, label: string) => out.report?.find((r) => r.label === label)?.value;

describe("checks.whichChanged", () => {
  it("names the group whose removal changes the result and the one that gives the earlier result back", async () => {
    const out = await run((ctx) => {
      const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const count = (c: ScriptContext) => c.model.ofKind("wall").length;
      wall(ctx, level, 0);
      const before = count(ctx);
      const added = [...wall(ctx, level, 10), ...wall(ctx, level, 20)];
      const other = ctx.model.ofKind("wall").map((w) => w.id).filter((id) => !added.includes(id));
      const found = checks.whichChanged(ctx, { groups: { added, first: other }, result: count, before });
      ctx.report("found", { now: found.now, changedBy: found.changedBy, restoredBy: found.restoredBy, notAssessed: found.notAssessed, values: found.groups.map((g) => [g.group, g.value, g.changes, g.restores]), summary: found.summary });
      ctx.report("walls after", count(ctx));
    });
    expect(reported(out, "found")).toEqual({
      now: 3, changedBy: ["added", "first"], restoredBy: ["added"], notAssessed: [],
      values: [["added", 1, true, true], ["first", 2, true, false]],
      summary: "Taking out added gives the earlier result back. Taking out added, first changes the result.",
    });
    // Nothing was taken out of the script's model for good.
    expect(reported(out, "walls after")).toBe(3);
  });

  it("says when no group changes the result", async () => {
    const out = await run((ctx) => {
      const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const ids = wall(ctx, level, 0);
      const found = checks.whichChanged(ctx, { groups: { walls: ids }, result: () => "same" });
      ctx.report("summary", found.summary);
    });
    expect(reported(out, "summary")).toBe("No group that could be taken out changes the result.");
  });

  it("refuses an edit or report inside the result, and ids not in the model", async () => {
    await expect(run((ctx) => {
      const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      checks.whichChanged(ctx, { groups: { walls: wall(ctx, level, 0) }, result: (c) => c.report("x", 1) });
    })).rejects.toThrow("ctx.report can't run inside checks.whichChanged's result: it works the result out on the model without group walls, and only reads.");
    await expect(run((ctx) => {
      building.level(ctx, { name: "Level 1", elevation: ft(0) });
      checks.whichChanged(ctx, { groups: { ghost: ["no-such-wall"] }, result: () => 1 });
    })).rejects.toThrow("checks.whichChanged: group ghost names no-such-wall, not in the script's model.");
  });
});
