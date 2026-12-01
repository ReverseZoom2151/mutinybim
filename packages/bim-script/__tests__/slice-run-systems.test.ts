/**
 * @jest-environment node
 *
 * A run in the slice brings its system (MutinyBench trace review, #256): a
 * script that reads run segments but not "mep_system" no longer sees its
 * runs as having "no system" in a kernel refusal.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, routes, runScript, sliceModel, units, type ScriptDefinition } from "../src";

installFirstPartyAddOns();

const empty = (modelId: string): ModelState => ({ modelId, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const execute = (model: ModelState, script: ScriptDefinition) => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

/** One level and one duct run on the supply system "sa-1". */
async function oneRun(): Promise<ModelState> {
  const seed = defineScript({
    kind: "route",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const ft = units.ft;
      const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      routes.along(ctx, { level, domain: "duct", size: routes.rect(units.in(12), units.in(8)), system: { id: "sa-1", kind: "supply_air", name: "Supply air" }, height: ft(10), points: [{ x: ft(0), y: ft(0) }, { x: ft(20), y: ft(0) }] });
    },
  });
  let snapshot: ModelState | undefined;
  const base = empty("runs");
  const checked = checkScriptOutput(base, await execute(base, seed), { features: SERVER_FEATURES, pictures: false, onAfterEdits: (model) => { snapshot = model; } });
  if (!checked.ok || !snapshot) throw new Error("The run fixture didn't build.");
  return snapshot;
}

describe("slice-run-systems: a run's system comes with the run", () => {
  it("a slice of run segments holds each segment's system", async () => {
    const model = await oneRun();
    const segments = Object.values(model.elements).filter((e) => e.kind === "run_segment");
    expect(segments.length).toBeGreaterThan(0);
    const slice = sliceModel(model, { kinds: ["run_segment"] });
    for (const seg of segments) {
      if (seg.kind !== "run_segment") continue;
      expect(slice.elements[seg.systemId]?.kind).toBe("mep_system");
    }
    // Only the run's own system: the slice doesn't take every system in the model.
    expect(Object.values(slice.elements).filter((e) => e.kind === "mep_system").map((e) => e.id)).toEqual(["sa-1"]);
  });

  it("a script reading run segments reads its run's system", async () => {
    const model = await oneRun();
    const reader = defineScript({
      kind: "route",
      reads: { kinds: ["run_segment"] },
      parameters: {},
      run(ctx) {
        const seg = ctx.model.ofKind("run_segment")[0];
        if (seg?.kind !== "run_segment") throw new Error("No run segment.");
        const system = ctx.model.get(seg.systemId);
        ctx.report("system", system.kind === "mep_system" ? system.name : null);
      },
    });
    const output = await execute(model, reader);
    expect(output.report?.find((r) => r.label === "system")?.value).toBe("Supply air");
  });
});
