/**
 * @jest-environment node
 *
 * MutinyBench request CS-04 seeds a firm rule with a parameter written
 * `{ value: 1, unit: "count" }`. "count" is a bim-units spelling of "ea", but
 * the requirements engine only took unit codes, so the parameter read as
 * missing (with a console error) and the requirement had no value.
 *
 * The same run showed the requirement's id was hard to reach: `why` on the
 * rule's record id ("rule:firm.exit_count") found nothing, because the rule
 * node matches the rule id ("firm.exit_count"), and a wrong id in
 * `set_requirement_state` was refused without naming the right one.
 *
 * Fails on main: 4 of the 5 tests.
 */
import { commandSchema, dependsOn, executeCommand, requirementById, requirementsAt, unbindRequirementsSnapshot, why, type ModelState } from "../src";
import { bindModelPacks, PackSet } from "../src/packs";
import { bindStudy, floor, run, writes, ZT_PACK } from "./g7-fixtures";

const ID = "requirement-ids-and-count-unit";
const REQ = "local:firm.exit_count:arch.exit_count:S102";

beforeAll(() => {
  bindModelPacks(ID, PackSet.create([ZT_PACK]));
  bindStudy(ID);
});
afterAll(() => unbindRequirementsSnapshot(ID));

const citation = { instrument: "Synthetic Egress Standard", edition: "2026", section: "2.1" };

/** CS-04's firm rule (anchored at Office 102 here), and one that counts the heads in Room 104 with the same unit spelling. */
function model(): ModelState {
  let m = floor(ID);
  m = run(m, { type: "add_local_rule", rule: { ruleId: "firm.exit_count", title: "Exits from the open office", summary: "The open office keeps the set number of exits (synthetic test rule).", discipline: "architecture", citation, applies: {}, appliesAt: { anchors: [{ kind: "space", id: "S102" }] }, reads: [], parameters: { n: { value: 1, unit: "count" } }, produces: [{ key: "arch.exit_count", anchor: "space", value: "{param.n}", unit: "count", compare: "at_least" }], verification: { status: "draft" } } });
  m = run(m, { type: "add_local_rule", rule: { ruleId: "firm.head_min", title: "Heads in the store", summary: "The store keeps at least the set number of heads (synthetic test rule).", discipline: "fire_protection", citation, applies: {}, appliesAt: { anchors: [{ kind: "space", id: "S104" }] }, reads: ["class.zt.head"], parameters: { n: { value: 1, unit: "count" } }, produces: [{ key: "zt.head_min", anchor: "space", value: "{param.n}", unit: "count", compare: "at_least", delivered: "class.zt.head" }], verification: { status: "draft" } } });
  return m;
}

function refusal(m: ModelState, command: unknown): string {
  const r = writes(() => executeCommand(m, commandSchema.parse(command)));
  return r.ok ? "" : r.error.message;
}

describe("requirement ids and the count unit", () => {
  it("a parameter in \"count\" reads as 1 ea: the requirement has its value and no error is logged", () => {
    const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const r = requirementById(model(), REQ);
      expect({ value: r?.value, problem: r?.problem }).toEqual({ value: 1, problem: undefined });
      expect(errors.mock.calls.filter((c) => String(c[0]).includes("doesn't know"))).toEqual([]);
    } finally {
      errors.mockRestore();
    }
  });

  it("a requirement in \"count\" checks what is delivered: two heads meet at least one", () => {
    const r = requirementsAt(model(), { kind: "space", id: "S104" }).find((x) => x.key === "zt.head_min");
    expect({ value: r?.value, state: r?.fulfilment.state, delivered: r?.fulfilment.delivered }).toEqual({ value: 1, state: "met", delivered: 2 });
  });

  it("why on a rule's record id finds the requirements the rule makes, as why on its rule id does", () => {
    const m = model();
    const ids = (node: Parameters<typeof why>[1]) => why(m, node).items.filter((i) => i.node.kind === "requirement").map((i) => i.node.id);
    expect(ids({ kind: "rule", id: "firm.exit_count" })).toEqual([REQ]);
    expect(ids({ kind: "rule", id: "rule:firm.exit_count" })).toEqual([REQ]);
    expect(ids({ kind: "element", id: "rule:firm.exit_count" })).toEqual([REQ]);
    expect(dependsOn(m, { kind: "rule", id: "rule:firm.exit_count" }).items.map((i) => i.node.id)).toEqual([REQ]);
  });

  it("a wrong requirement id is refused with the ids that match its rule or key", () => {
    const m = model();
    for (const guess of ["firm.exit_count:S102", "rule:firm.exit_count", "firm.exit_count"]) {
      expect(refusal(m, { type: "set_requirement_state", requirementId: guess, status: "verified", by: "K. Example" })).toBe(`There is no requirement ${guess} on this model now; its rule may no longer apply. Did you mean ${REQ}?`);
    }
  });

  it("a guess that matches nothing keeps the plain refusal", () => {
    expect(refusal(model(), { type: "set_requirement_state", requirementId: "nothing.like.it", status: "verified", by: "K. Example" })).toBe("There is no requirement nothing.like.it on this model now; its rule may no longer apply");
  });

  it("canonical rule ids take precedence over record-id aliases when both exist", () => {
    let m = floor(ID);
    m = run(m, {
      type: "add_local_rule",
      rule: {
        ruleId: "foo",
        title: "Foo limit",
        summary: "Synthetic rule stored under element id rule:foo.",
        discipline: "architecture",
        citation,
        applies: {},
        appliesAt: { anchors: [{ kind: "space", id: "S102" }] },
        reads: [],
        parameters: { n: { value: 1, unit: "count" } },
        produces: [{ key: "test.foo", anchor: "space", value: "{param.n}", unit: "count", compare: "at_least" }],
        verification: { status: "draft" },
      },
    });
    m = run(m, {
      type: "add_local_rule",
      rule: {
        ruleId: "rule:foo",
        title: "Colon-prefixed rule limit",
        summary: "Synthetic rule whose canonical ruleId collides with rule:foo element id.",
        discipline: "architecture",
        citation,
        applies: {},
        appliesAt: { anchors: [{ kind: "space", id: "S104" }] },
        reads: [],
        parameters: { n: { value: 2, unit: "count" } },
        produces: [{ key: "test.rule_foo", anchor: "space", value: "{param.n}", unit: "count", compare: "at_least" }],
        verification: { status: "draft" },
      },
    });
    const fooReq = "local:foo:test.foo:S102";
    const ruleFooReq = "local:rule:foo:test.rule_foo:S104";
    const whyIds = (node: Parameters<typeof why>[1]) => why(m, node).items.filter((i) => i.node.kind === "requirement").map((i) => i.node.id);
    expect(whyIds({ kind: "rule", id: "rule:foo", provider: "local" })).toEqual([ruleFooReq]);
    expect(whyIds({ kind: "rule", id: "rule:foo" })).toEqual([ruleFooReq]);
    expect(dependsOn(m, { kind: "rule", id: "rule:foo", provider: "local" }).items.map((i) => i.node.id)).toEqual([ruleFooReq]);
    expect(dependsOn(m, { kind: "rule", id: "rule:foo" }).items.map((i) => i.node.id)).toEqual([ruleFooReq]);
    expect(whyIds({ kind: "rule", id: "foo", provider: "local" })).toEqual([fooReq]);
    expect(whyIds({ kind: "element", id: "rule:foo" })).toEqual([fooReq]);
  });
});
