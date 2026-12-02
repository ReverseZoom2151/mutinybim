/**
 * @jest-environment node
 *
 * `why` on an element lists the model-wide requirements that reach it: the
 * ones it counts toward, and the ones whose rule names one of its classes.
 * Before, `why` read only an element's space, the spaces it bounds and its
 * own anchor, never the model's, so a model-wide rule about water heaters
 * never showed on a water heater (#275). A model-wide rule that names no
 * class still stays off every element's answer: it is about the model.
 */
import { CLASS_POINT, commandSchema, planCommit, why, withUpgradePolicy, type Actor, type BimElement, type ModelState, type RuleRecord } from "../src";
import { bindModelPacks, contribute, definePack, PackSet } from "../src/packs";
import { floor } from "./g7-fixtures";

const ID = "why-model-wide";
const ACTOR: Actor = { id: "user-test", name: "Test Author", kind: "human" };

const PACK = definePack({ id: "zw", name: "Model-wide why test add-on", version: "1.0.0", kernel: "^1.4.0" }, [
  contribute(CLASS_POINT, [
    { id: "zw.heater", label: "Test heaters", discipline: "general" },
    { id: "zw.pump", label: "Test pumps", discipline: "general" },
  ]),
]);

function localRule(ruleId: string, title: string, classes: readonly string[] | undefined, produces: RuleRecord["produces"]): RuleRecord {
  return {
    ruleId,
    provider: "local",
    citation: { instrument: "Test local rules", edition: "2026", section: ruleId },
    title,
    summary: "A test requirement in the author's words.",
    discipline: "plumbing",
    applies: classes ? { classes } : {},
    reads: [],
    produces,
    verification: { status: "verified" },
  };
}

let key = 0;
function commit(m: ModelState, command: unknown): ModelState {
  key += 1;
  const d = withUpgradePolicy(() => true, () => planCommit(m, [], { idempotencyKey: `why-model-wide-${key}`, baseRevision: m.revision, actor: ACTOR, command: commandSchema.parse(command) }, () => "2026-12-02T10:00:00.000Z"));
  if (!d.ok) throw new Error(d.error.message);
  return d.model;
}

function part(id: string, classId: string): BimElement {
  return { version: 1, authoredRev: {}, id, kind: "part", typeId: `pt-${id}`, levelId: "L1", position: { x: 6000, y: 4000 }, offsetMm: 0, rotationDeg: 0, mark: id, values: {}, classId } as unknown as BimElement;
}

function model(): ModelState {
  const base = floor(ID);
  let m: ModelState = { ...base, elements: { ...base.elements, "WH-1": part("WH-1", "zw.heater"), "P-1": part("P-1", "zw.pump") } };
  m = commit(m, { type: "add_local_rule", rule: localRule("heater-relief", "Water heater relief valve", ["zw.heater"], [{ key: "zw.relief_valves", anchor: "model", value: "1 ea", unit: "ea", compare: "at_least" }]) });
  m = commit(m, { type: "add_local_rule", rule: localRule("permit-set", "Permit set issued", undefined, [{ key: "zw.permit_sets", anchor: "model", value: "1 ea", unit: "ea", compare: "at_least" }]) });
  return m;
}

const labels = (m: ModelState, id: string) => why(m, { kind: "element", id }).items.map((i) => i.label);

describe("why on an element lists the model-wide requirements that reach it", () => {
  beforeAll(() => bindModelPacks(ID, PackSet.create([PACK])));

  it("lists a model-wide requirement whose rule names the element's class, with the rule that produces it", () => {
    const answer = why(model(), { kind: "element", id: "WH-1" });
    expect(answer.empty).toBeUndefined();
    expect(answer.items.map((i) => i.node)).toEqual(
      expect.arrayContaining([
        { kind: "requirement", id: "local:heater-relief:zw.relief_valves:model", provider: "local" },
        { kind: "rule", id: "heater-relief", provider: "local" },
      ]),
    );
    expect(answer.items.find((i) => i.node.kind === "requirement")?.label).toBe("Water heater relief valve in the model");
  });

  it("leaves it off an element of another class", () => {
    expect(labels(model(), "P-1").some((l) => l.includes("Water heater relief valve"))).toBe(false);
  });

  it("leaves a model-wide requirement whose rule names no class off every element", () => {
    const m = model();
    for (const id of ["WH-1", "P-1"]) expect(labels(m, id).some((l) => l.includes("Permit set issued"))).toBe(false);
  });

  it("still lists it on the requirement itself", () => {
    const answer = why(model(), { kind: "requirement", id: "local:heater-relief:zw.relief_valves:model" });
    expect(answer.items.some((i) => i.label === "Water heater relief valve in the model")).toBe(true);
  });
});
