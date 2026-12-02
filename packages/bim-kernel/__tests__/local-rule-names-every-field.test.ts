/**
 * `add_local_rule` refused a rule one missing field at a time, and named a
 * nested field in words only ("needs a verification status", not
 * `verification.status`). In MutinyBench (#220) v3.3 request CS-01 the
 * agents' rules were refused 11 and 6 times, each time for the next field,
 * and gave up. A refusal now lists every missing or wrong field at once, by
 * its path.
 *
 * The rules below are ones the agents sent (sonnet's first and seventh,
 * haiku's first), unchanged.
 */
import { executeCommand, readRuleRecord } from "../src";
import { ruleRecordProblems } from "../src/graph/records";
import { bindModelPacks, PackSet } from "../src/packs";
import { floor, writes, ZT_PACK } from "./g7-fixtures";

const ID = "local-rule-fields";

beforeAll(() => bindModelPacks(ID, PackSet.create([ZT_PACK])));

function refusal(rule: Record<string, unknown>): string {
  const r = writes(() => executeCommand(floor(ID), { type: "add_local_rule", rule }));
  if (r.ok) throw new Error("the rule was stored");
  return r.error.message;
}

const EVERY_REQUIRED = ["ruleId", "citation.instrument", "citation.edition", "citation.section", "title", "summary", "discipline", "reads", "produces", "verification.status"];

describe("add_local_rule names every missing field at once, by path (CS-01)", () => {
  it("sonnet's first rule: one refusal names all nine missing fields", () => {
    const msg = refusal({ title: "Classroom outdoor air minimum", citation: "Synthetic Mechanical Standard 2026 §4.2", value: 250, unit: "CFM" });
    expect(msg).toMatch(/^That rule can't be stored\. These 9 fields are missing or wrong: ruleId \(text\); citation\.instrument \(text\);/);
    for (const path of EVERY_REQUIRED.filter((p) => p !== "title")) expect(msg).toContain(path);
    expect(msg).not.toMatch(/\btitle\b/);
  });

  it("haiku's first rule: one refusal names every required field", () => {
    const msg = refusal({ id: "firm.classroom-oa-min-250", name: "Classroom minimum outdoor air", appliesTo: "classroom", minOutdoorAirCfm: 250, basis: "per classroom", citation: "Synthetic Mechanical Standard 2026 §4.2" });
    for (const path of EVERY_REQUIRED) expect(msg).toContain(path);
  });

  it("sonnet's seventh rule: the one field left is named by its path, verification.status, with the values it takes", () => {
    const msg = refusal({
      ruleId: "classroom-oa-min",
      title: "Classroom outdoor air minimum",
      citation: { instrument: "Synthetic Mechanical Standard", edition: "2026", section: "4.2" },
      summary: "Each classroom needs at least 250 CFM of outdoor air.",
      discipline: "mechanical",
      reads: ["oa_cfm"],
      produces: [],
      verificationStatus: "unverified",
      value: 250,
      unit: "CFM",
    });
    expect(msg).toContain("verification.status");
    expect(msg).toContain('verification: { status: "proposed" }');
    for (const path of EVERY_REQUIRED.filter((p) => p !== "verification.status")) expect(msg).not.toContain(`${path} (`);
  });

  it("names a wrong requirement inside produces by its index", () => {
    const msg = refusal({
      ruleId: "firm.x",
      title: "X",
      summary: "Our own minimum.",
      discipline: "architecture",
      citation: { instrument: "Firm practice", edition: "2026", section: "F-1" },
      reads: [],
      produces: [{ key: "arch.door_width", anchor: "space", value: "36" }],
      verification: { status: "proposed" },
    });
    expect(msg).toContain("produces[0].unit");
    expect(msg).toContain("produces[0].compare");
  });

  it("a whole rule is stored, and a reader still gives the first reason in the words it always did", () => {
    const rule = {
      ruleId: "firm.x",
      title: "X",
      summary: "Our own minimum.",
      discipline: "architecture",
      citation: { instrument: "Firm practice", edition: "2026", section: "F-1" },
      reads: [],
      produces: [{ key: "arch.door_width", anchor: "space", value: "36", unit: "in", compare: "at_least" }],
      verification: { status: "proposed" },
    };
    expect(writes(() => executeCommand(floor(ID), { type: "add_local_rule", rule })).ok).toBe(true);
    expect(ruleRecordProblems({ ...rule, provider: "local" })).toEqual([]);
    expect(ruleRecordProblems({ ...rule, provider: "local", produces: new Array(1), tables: new Array(1) })).toEqual([
      expect.objectContaining({ path: "produces[0]" }),
      expect.objectContaining({ path: "tables[0]" }),
    ]);
    expect(
      ruleRecordProblems({
        ...rule,
        provider: "local",
        tables: [
          { id: "t1", columns: ["a"], rows: new Array(1) },
          { id: "t2", columns: ["a"], rows: [new Array(1)] },
        ],
        carriedForward: new Array(1),
        appliesAt: { anchors: new Array(1) },
      }),
    ).toEqual([
      expect.objectContaining({ path: "tables[0].rows" }),
      expect.objectContaining({ path: "tables[1].rows" }),
      expect.objectContaining({ path: "carriedForward" }),
      expect.objectContaining({ path: "appliesAt.anchors" }),
    ]);
    expect(readRuleRecord({ ...rule, provider: "local", verification: undefined })).toEqual({ ok: false, reason: "rule firm.x needs a verification status" });
    expect(readRuleRecord({ provider: "local" })).toEqual({ ok: false, reason: "a rule needs a ruleId" });
  });
});
