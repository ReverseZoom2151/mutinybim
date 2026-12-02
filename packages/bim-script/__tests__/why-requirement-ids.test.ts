/**
 * @jest-environment node
 *
 * MutinyBench request CS-04: an agent had to find a requirement's id to
 * override it. `ctx.decisions.why` on the rule's record id
 * ("rule:firm.exit_count", the id a model read lists) answered nothing, and
 * `why` on a room the script's reads left out answered nothing without
 * saying why. Now the rule's record answers with the requirements its rule
 * makes (each with its id), and an id outside the reads says to add its kind.
 *
 * Fails on main: 2 of the 3 tests.
 */
import { serverProtocol } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, runScript, sliceModel, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";

const REQ = "local:firm.exit_count:arch.exit_count:S1";

function model(): ModelState {
  const outline = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }];
  const els = [
    { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
    { id: "S1", version: 1, authoredRev: {}, kind: "space", name: "Open office", number: "101", levelId: "L1", bounds: { kind: "outline", outline }, origin: { kind: "drawn" }, use: { libraryId: "test", useId: "office" }, occupants: 4 },
  ] as unknown as BimElement[];
  const m: ModelState = { modelId: "why-requirement-ids", revision: 1 as Revision, elements: Object.fromEntries(els.map((e) => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
  const rule: Command = {
    type: "add_local_rule",
    rule: { ruleId: "firm.exit_count", title: "Exits from the open office", summary: "The open office keeps the set number of exits (synthetic test rule).", discipline: "architecture", citation: { instrument: "Synthetic Egress Standard", edition: "2026", section: "2.1" }, applies: {}, appliesAt: { anchors: [{ kind: "space", id: "S1" }] }, reads: [], parameters: { n: { value: 1, unit: "count" } }, produces: [{ key: "arch.exit_count", anchor: "space", value: "{param.n}", unit: "count", compare: "at_least" }], verification: { status: "draft" } },
  } as Command;
  const r = withUpgradePolicy(() => true, () => executeCommand(m, rule));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

async function report<T>(script: ScriptDefinition): Promise<T> {
  const slice = sliceModel(model(), script.manifest.reads, [], serverProtocol().features);
  const out: ScriptOutput = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:why-requirement-ids" }));
  return out.report?.find((r) => r.label === "why")?.value as T;
}

interface Why {
  readonly requirements: { readonly items: readonly { readonly node: { readonly kind: string; readonly id: string } }[]; readonly empty?: string };
}
const requirementIds = (w: Why) => w.requirements.items.filter((i) => i.node.kind === "requirement").map((i) => i.node.id);

describe("ctx.decisions.why reaches requirement ids", () => {
  it("a room the script reads: its requirements, each with the id set_requirement_state takes", async () => {
    const w = await report<Why>(defineScript({ kind: "layout", parameters: {}, reads: { kinds: ["space", "rule"] }, run: (ctx) => ctx.report("why", ctx.decisions.why("S1")) }));
    expect(requirementIds(w)).toEqual([REQ]);
  });

  it("the rule's record id answers with the requirements its rule makes", async () => {
    const w = await report<Why>(defineScript({ kind: "layout", parameters: {}, reads: { kinds: ["space", "rule"] }, run: (ctx) => ctx.report("why", ctx.decisions.why("rule:firm.exit_count")) }));
    expect(requirementIds(w)).toEqual([REQ]);
  });

  it("a room the script's reads leave out: says so, and what to add", async () => {
    const w = await report<Why>(defineScript({ kind: "layout", parameters: {}, reads: { kinds: ["rule"] }, run: (ctx) => ctx.report("why", ctx.decisions.why("S1")) }));
    expect(w.requirements.items).toEqual([]);
    expect(w.requirements.empty).toBe('S1 isn\'t in what this script reads, so nothing can be said about it. Add its kind to the script\'s reads (reads.kinds, such as "space" for a room) and run it again.');
  });
});
