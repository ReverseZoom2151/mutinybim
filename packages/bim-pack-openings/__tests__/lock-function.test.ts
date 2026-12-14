/** @jest-environment node */
// Idea 354 (first step): the door's lock function as a typed choice, and a question when it differs from what the
// designer's saved lock-function table expects for a room use beside the door. Made-up uses, functions and table.
import { runPackLint } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { LAYOUT_RULE_IDS, LOCK_FUNCTIONS, OPENINGS_PARAMETER_SET, RULE_BASIS, tierOf } from "../src";
import { apply, emptyModel, level, openingsSet, recordIdOf, refusal, setValues, wall } from "./helpers/model";

const set = openingsSet();
const RULE = LAYOUT_RULE_IDS.lockFunctionQuestion;

// W-1 runs from (0, 0) to (3000, 0), 200 thick; D-1 sits at x 1500. SLEEP-1 lies on +y, CORR-1 on -y.
const door = (values: Record<string, unknown> = {}) => ({ type: "create_hosted", elementId: "D-1", kind: "opening", openingType: "door", mark: "D-1", hostId: "W-1", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 }, values });
const use = (useId: string, name: string) => ({ libraryId: "test-only-uses", useId, name });
const space = (spaceId: string, number: string, name: string, y0: number, y1: number, u?: ReturnType<typeof use>) => ({
  spaceId,
  number,
  name,
  levelId: "L1",
  outline: [{ x: 0, y: y0 }, { x: 3000, y: y0 }, { x: 3000, y: y1 }, { x: 0, y: y1 }],
  ...(u ? { use: u } : {}),
});
const SLEEPING = use("test-sleeping", "Test sleeping room");
const CORRIDOR = use("test-corridor", "Test corridor");

const TABLE = {
  type: "openings.lock_function_table",
  id: "TEST-ONLY-LOCK-TABLE",
  slot: "openings.lock_function_matrix",
  scope: "project",
  name: "Test-only lock table",
  columns: [
    { key: "space_use", label: "Space use" },
    { key: "lock_function", label: "Lock function" },
  ],
  rows: [
    ["test-sleeping", "PRIVACY"],
    ["Test sleeping room", "ENTRANCE"],
    ["test-storage", "STOREROOM"],
  ],
  citation: { source: "Test-only values; not compliance guidance" },
};
const saveTable = (t: Record<string, unknown> = TABLE) => ({ type: "save_catalog_entry", entry: t });

function model(fn: string | null, opts: { table?: boolean; sleepUse?: ReturnType<typeof use> | null; corridorUse?: boolean } = {}): ModelState {
  const spaces = [space("SP-1", "101", "Bedroom", 100, 3000, opts.sleepUse === null ? undefined : (opts.sleepUse ?? SLEEPING)), space("SP-2", "100", "Hall", -3000, -100, opts.corridorUse ? CORRIDOR : undefined)];
  return apply(set, emptyModel("openings-lock"), [level, ...(opts.table === false ? [] : [saveTable()]), wall("W-1", 0), door(fn === null ? {} : { "openings.lock_function": fn }), { type: "create_space", spaces }]);
}

const findings = (m: ModelState) => runPackLint(m, set).filter((f) => f.rule === RULE);

describe("the door field", () => {
  it("adds Lock function (Openings) to doors as a choice of the five functions", () => {
    const f = OPENINGS_PARAMETER_SET.parameters.find((p) => p.key === "openings.lock_function");
    expect([f?.label, f?.valueType, f?.classes]).toStrictEqual(["Lock function (Openings)", "choice", ["arch.door"]]);
    expect(f && "choices" in f ? f.choices : null).toStrictEqual(["PASSAGE", "PRIVACY", "STOREROOM", "ENTRANCE", "CLASSROOM"]);
    expect([...LOCK_FUNCTIONS]).toStrictEqual(["PASSAGE", "PRIVACY", "STOREROOM", "ENTRANCE", "CLASSROOM"]);
  });
});

describe("openings.lock_function_question", () => {
  it("asks, as info, when a sleeping room's door has a passage function the table doesn't expect", () => {
    const m = model("PASSAGE");
    const [f, ...rest] = findings(m);
    expect(rest).toStrictEqual([]);
    expect(f?.severity).toBe("info");
    expect([...(f?.elementIds ?? [])]).toStrictEqual(["D-1", "SP-1", recordIdOf("openings.lock_function_table", "TEST-ONLY-LOCK-TABLE")]);
    expect(f?.message).toBe('D-1: lock function PASSAGE, but Test-only lock table expects PRIVACY or ENTRANCE for Test sleeping room (space 101). Is that intended?');
  });

  it("is silent for a function the table expects, matched by the use's id or by its name", () => {
    expect(findings(model("PRIVACY"))).toStrictEqual([]);
    expect(findings(model("ENTRANCE"))).toStrictEqual([]);
    // Name match ignores case and end spaces.
    const byName = apply(set, emptyModel("openings-lock"), [level, saveTable({ ...TABLE, rows: [["  test SLEEPING room ", "PRIVACY"]] }), wall("W-1", 0), door({ "openings.lock_function": "PRIVACY" }), { type: "create_space", spaces: [space("SP-1", "101", "Bedroom", 100, 3000, SLEEPING)] }]);
    expect(findings(byName)).toStrictEqual([]);
  });

  it("never asks from a room name, a use the table doesn't name, a blank function or a missing table", () => {
    // The room is called "Bedroom", but it has no use pinned: a name alone changes nothing.
    expect(findings(model("PASSAGE", { sleepUse: null }))).toStrictEqual([]);
    // The corridor's use isn't in the table, so it expects nothing.
    expect(findings(model("PASSAGE", { sleepUse: null, corridorUse: true }))).toStrictEqual([]);
    expect(findings(model(null))).toStrictEqual([]);
    expect(findings(model("PASSAGE", { table: false }))).toStrictEqual([]);
  });

  it("asks again once the function changes, and stops once it matches", () => {
    const m = model("PRIVACY");
    expect(findings(m)).toStrictEqual([]);
    const changed = apply(set, m, [setValues(["D-1"], { "openings.lock_function": "STOREROOM" })]);
    expect(findings(changed).map((f) => f.message)).toStrictEqual(['D-1: lock function STOREROOM, but Test-only lock table expects PRIVACY or ENTRANCE for Test sleeping room (space 101). Is that intended?']);
  });

  it("is an undecided coordination question in the tier table, standing for no other rule", () => {
    expect(tierOf(RULE)).toBe("coordination");
    expect(RULE_BASIS[RULE]?.notChecked).toStrictEqual({ standsFor: [] });
  });
});

describe("the lock-function table", () => {
  it("refuses a table without its two columns, a blank use, or a function that isn't one of the five", () => {
    expect(refusal(set, emptyModel("m"), saveTable({ ...TABLE, columns: [TABLE.columns[0]], rows: [["test-sleeping"]] }))).toContain("lock_function");
    expect(refusal(set, emptyModel("m"), saveTable({ ...TABLE, rows: [["  ", "PRIVACY"]] }))).toContain("column space_use, row 1: the space use must be a use's id or name");
    expect(refusal(set, emptyModel("m"), saveTable({ ...TABLE, rows: [["test-sleeping", "DEADBOLT"]] }))).toContain("the lock function must be one of PASSAGE, PRIVACY, STOREROOM, ENTRANCE, CLASSROOM");
  });
});
