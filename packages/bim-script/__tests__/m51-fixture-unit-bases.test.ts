/**
 * @jest-environment node
 *
 * Idea #51 (fixture units on more than one code basis), first step: five
 * fixtures and two synthetic fixture unit tables, printing both totals. The
 * second basis is compared with the first: which fixture moved the total and
 * by how much, a fixture a basis has no units for (unknown, not zero), and the
 * gap with a printed total. The tables are made up for the test.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import example from "../examples/fixture-unit-bases";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { buildSheetSceneFor, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, equipment, plumbing, runScript, sliceModel, units, type FixtureUnitBasesResult, type FixtureUnitBasesSpec, type ScriptOutput } from "@permitzip/bim-script";

installFirstPartyAddOns();

function emptyModel(): ModelState {
  const model: ModelState = { modelId: "m51", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const r = withUpgradePolicy(() => true, () => executeCommand(model, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

/** Five fixtures: two WC-1, one LAV-1, one MS-1 and one FD-1. */
const FIXTURES: ReadonlyArray<readonly [string, string, number]> = [
  ["builtin:plumbing-wc-flush-tank@1", "WC-1", 2],
  ["builtin:plumbing-wc-flush-tank@1", "WC-1", 6],
  ["builtin:plumbing-lavatory@1", "LAV-1", 10],
  ["builtin:plumbing-mop-sink@1", "MS-1", 14],
  ["builtin:plumbing-floor-drain@1", "FD-1", 18],
];

async function fixtureUnits(spec: FixtureUnitBasesSpec): Promise<FixtureUnitBasesResult> {
  let got: FixtureUnitBasesResult | null = null;
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["part", "part_type"], partTypes: ["*"] },
    parameters: {},
    run(ctx) {
      for (const [type, mark, x] of FIXTURES) equipment.place(ctx, { level: "L1", type, at: { x: units.ft(x), y: units.ft(4) }, mark });
      got = plumbing.fixtureUnitBases(ctx, spec);
    },
  });
  const model = emptyModel();
  const output = (await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:m51" })) as ScriptOutput;
  expect(output.kind).toBe("edits");
  if (!got) throw new Error("the script did not reach fixtureUnitBases");
  return got;
}

const NATIONAL = { "WC-1": 6, "LAV-1": 1, "MS-1": 3, "FD-1": 2 };
const CITY = { "WC-1": 8, "LAV-1": 1, "MS-1": 3, "FD-1": 2 };

describe("plumbing.fixtureUnitBases", () => {
  it("reads the same type allowances as P-001 and follows a type edit", async () => {
    const model = createShowcaseDemoModel("fu-bases");
    const check = async (m: ModelState, expected: number) => {
      const output = await runScript(example, {
        slice: sliceModel(m, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:fu-bases",
      });
      if (output.kind !== "edits") throw new Error("Expected a fixture unit report");
      expect(output.batches).toHaveLength(0);
      expect(output.report?.[0]?.value).toMatchObject({
        totals: [{ total: 26, gap: 0 }, { total: expected, gap: expected - 32, moves: [
          { fixture: "Water closet, flushometer", count: 4, change: expected - 26 },
        ] }],
      });
      const text = buildSheetSceneFor(m, "sheet-p001", { projectName: "Fixture comparison" })
        .primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
      expect(text).toEqual(expect.arrayContaining(["FU A", "FU B", "B - A", "26 ea", expected + " ea", (expected - 26) + " ea"]));
    };
    await check(model, 34);
    const result = withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "set_parameters", id: "wc-101", scope: "type", values: { demo_fu_b: 9 },
    }));
    if (!result.ok) throw new Error(result.error.message);
    await check(result.model, 38);
  }, 120_000);

  it("prints both totals for five fixtures and names the fixture that moved the second", async () => {
    const fu = await fixtureUnits({ bases: { National: NATIONAL, City: CITY } });
    expect(fu.fixtures.map((f) => [f.fixture, f.count])).toEqual([["FD-1", 1], ["LAV-1", 1], ["MS-1", 1], ["WC-1", 2]]);
    expect(fu.totals.map((t) => [t.basis, t.total, t.complete])).toEqual([["National", 18, true], ["City", 22, true]]);
    expect(fu.totals[1]?.moves).toEqual([{ fixture: "WC-1", count: 2, from: 6, to: 8, change: 4 }]);
    expect(fu.summary[0]).toBe("National: 18 fixture units");
    expect(fu.summary[1]).toBe("City: 22 fixture units; 4 more than National; WC-1 moved it most (2 × 6 → 8, +4)");
  });

  it("leaves a fixture with no units out of that basis's total and says so, never as zero", async () => {
    const { "FD-1": _drain, ...cityWithoutDrain } = CITY;
    const fu = await fixtureUnits({ bases: { National: NATIONAL, City: cityWithoutDrain } });
    const city = fu.totals[1];
    expect(city?.total).toBe(20);
    expect(city?.complete).toBe(false);
    expect(city?.unknown).toEqual(["FD-1"]);
    expect(fu.summary[1]).toContain("not counting FD-1, which has no units in this basis");
  });

  it("gives the gap with a printed total", async () => {
    const fu = await fixtureUnits({ bases: { National: NATIONAL, City: CITY }, printed: { National: 18, City: 20 } });
    expect(fu.totals.map((t) => [t.printed, t.gap])).toEqual([[18, 0], [20, 2]]);
    expect(fu.summary[0]).toContain("matches the printed 18");
    expect(fu.summary[1]).toContain("the drawings print 20 (2 fewer)");
  });

  it("matches by family name when asked, case and spaces ignored", async () => {
    const fu = await fixtureUnits({ bases: { A: { " water closet, flush tank ": 4 }, B: { "WATER CLOSET, FLUSH TANK": 5 } }, match: "family" });
    expect(fu.fixtures).toHaveLength(1);
    expect(fu.fixtures[0]?.count).toBe(2);
    expect(fu.totals.map((t) => t.total)).toEqual([8, 10]);
  });

  it("refuses a misspelled option and a bad table, in words", async () => {
    await expect(fixtureUnits({ bases: { A: NATIONAL }, prnted: { A: 1 } } as unknown as FixtureUnitBasesSpec)).rejects.toThrow(/Unknown plumbing\.fixtureUnitBases option "prnted"/);
    await expect(fixtureUnits({ bases: { A: { "WC-1": -1 } } })).rejects.toThrow(/gives WC-1 -1 fixture units; give a number 0 or more/);
    await expect(fixtureUnits({ bases: { A: NATIONAL }, printed: { B: 3 } })).rejects.toThrow(/printed total is given for "B", which isn't one of the bases/);
  });
});
