/** @jest-environment node */
/**
 * Idea 309, first step: a printed door-width column joined by mark to the exit-width rule's verdict, each disagreement
 * classed. The schedule, the marks and the exit table are made up (the test-only table: 888 mm clear from 35
 * occupants); nothing here is compliance guidance.
 */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { OCCUPANT_LOAD_KEY, OPENINGS_READS, OPENINGS_READ_IDS, OPENINGS_SCRIPT_ENTRIES, RULE_IDS, openings, printedColumnJoin, type PrintedColumnInput, type SuppliedVerdict, type PrintedColumnJoin } from "../src";
import { saveExitTable } from "./fixtures/exit-table";
import { apply, door, emptyModel, level, openingsSet, wall } from "./helpers/model";

const set = openingsSet();
const EXIT = { "architecture.door_operation": "SINGLE_SWING_LEFT", [OCCUPANT_LOAD_KEY]: 60, "openings.egress_direction": "INWARD" };

/** Doors D-1..D-6, each in its own wall; D-4 isn't an exit door. Metric, so lengths print in mm. */
function model(): ModelState {
  const empty = emptyModel("openings-printed-column");
  const doors: [string, Record<string, unknown>, number][] = [
    ["D-1", EXIT, 900],
    ["D-2", EXIT, 900],
    ["D-3", EXIT, 850],
    ["D-4", { "architecture.door_operation": "SINGLE_SWING_LEFT" }, 900],
    ["D-5", EXIT, 900],
    ["D-6", EXIT, 900],
    ["D-7", EXIT, 900],
  ];
  return apply(set, { ...empty, settings: { ...empty.settings, unitSystem: "metric" } }, [
    level,
    ...doors.flatMap(([id, values, width], i) => [wall(`W-${i + 1}`, i), door(id, `W-${i + 1}`, values, width)]),
    saveExitTable(),
  ]);
}

const PRINTED: PrintedColumnInput = {
  rule: RULE_IDS.exitClearWidth,
  source: "Synthetic door schedule, sheet A-601, issue 1",
  column: "WIDTH",
  tolerance: "1 mm",
  rows: [
    { mark: "D-1", value: "900 mm" },
    { mark: "D-2", value: "860 mm" },
    { mark: "D-3", value: "850 mm" },
    { mark: "D-4", value: "900 mm" },
    { mark: "D-6", value: "36" },
    { mark: "D-7", value: "900 mm" },
    { mark: "D-7", value: "3'-0\"" },
    { mark: "D-9", value: "900 mm" },
  ],
};

const join = (m: ModelState, input: PrintedColumnInput = PRINTED) => {
  const r = withPackSet(set, () => printedColumnJoin(m, input));
  if ("refused" in r) throw new Error(r.refused);
  return r;
};
const row = (j: PrintedColumnJoin, mark: string) => j.rows.find((r) => r.mark === mark);

describe("a printed door-width column joined to openings.exit_clear_width", () => {
  const m = model();
  const j = join(m);

  it("joins each printed row to the door with its mark and says what it found", () => {
    expect(j.rows.map((r) => [r.mark, r.status])).toEqual([
      ["D-1", "agree"],
      ["D-2", "disagree"],
      ["D-3", "disagree"],
      ["D-4", "not_checked"],
      ["D-5", "unprinted"],
      ["D-6", "unreadable"],
      ["D-7", "ambiguous"],
      ["D-9", "unmodelled"],
    ]);
    expect(j.counts).toEqual({ agree: 1, disagree: 2, not_checked: 1, unreadable: 1, unprinted: 1, unmodelled: 1, ambiguous: 1 });
    expect(j).toMatchObject({ rule: RULE_IDS.exitClearWidth, printedValue: "door width", source: PRINTED.source, column: "WIDTH", tolerance: "1 mm" });
  });

  it("the model's verdict is the rule's own: it fails exactly the doors lint flags", () => {
    const flagged = runPackLint(m, set).filter((f) => f.rule === RULE_IDS.exitClearWidth).flatMap((f) => f.elementIds).filter((id) => id.startsWith("D-"));
    const failed = j.rows.filter((r) => r.modelVerdict === "fails").flatMap((r) => r.elementIds);
    expect(failed).toEqual(flagged);
    expect(failed).toEqual(["D-3"]);
  });

  it("a model width that isn't the printed width is a proposed model error, and says when the verdict would flip", () => {
    expect(row(j, "D-2")).toMatchObject({
      printedLength: "860 mm",
      modelLength: "900 mm",
      modelVerdict: "passes",
      printedVerdict: "fails",
      class: { value: "model", by: "proposed" },
    });
    expect(row(j, "D-2")?.why).toBe("the model's door is 900 mm wide and the printed schedule says 860 mm; the rule passes the model's width but would flag the printed one");
  });

  it("a printed width the rule flags is a proposed design question, and names the table row it is held to", () => {
    expect(row(j, "D-3")).toMatchObject({ modelVerdict: "fails", printedVerdict: "fails", class: { value: "design", by: "proposed" } });
    expect(row(j, "D-3")?.why).toBe('the scheduled width 850 mm is itself short of the 888 mm clear that 60 occupants need (exit table "Test-only exit table"); if that table row is wrong for this door, it is a rule error');
    expect(j.classes).toEqual({ model: 1, rule: 0, design: 1 });
  });

  it("never reads a door it can't check, a bare number or a doubled mark as agreement", () => {
    expect(row(j, "D-4")).toMatchObject({ modelVerdict: null, printedVerdict: null, why: "the exit-width rule doesn't apply: it isn't an exit door" });
    expect(row(j, "D-6")?.why).toContain("isn't a length above 0 with its unit");
    expect(row(j, "D-7")).toMatchObject({ printed: "900 mm | 3'-0\"", why: "the printed column lists mark D-7 2 times" });
    for (const r of j.rows) if (r.status !== "disagree") expect(r.class).toBeUndefined();
  });

  it("an exit door with no occupant load is not checked, with the reason", () => {
    const noLoad = apply(set, model(), [{ type: "set_element_values", elementIds: ["D-1"], values: { [OCCUPANT_LOAD_KEY]: null, "openings.egress_door": true } }]);
    expect(row(join(noLoad), "D-1")).toMatchObject({ status: "not_checked", why: "the exit-width rule doesn't check it: no occupant load is supplied" });
  });

  it("a person's call classes a disagreement and overrides the proposal; a call on anything else is noted, not applied", () => {
    const called = join(m, { ...PRINTED, calls: [{ mark: "D-3", class: "rule", why: "this corridor door takes the 1-occupant row" }, { mark: "D-1", class: "model", why: "typo" }] });
    expect(row(called, "D-3")?.class).toEqual({ value: "rule", by: "person", why: "this corridor door takes the 1-occupant row" });
    expect(called.classes).toEqual({ model: 1, rule: 1, design: 0 });
    expect(row(called, "D-1")?.class).toBeUndefined();
    expect(called.notes).toContain("The call for mark D-1 is ignored: it isn't a disagreement here (agree).");
  });

  it("a wider tolerance makes two widths the same; the verdicts on either side of the minimum are then a design question", () => {
    const wide = join(m, { ...PRINTED, tolerance: "50 mm" });
    expect(row(wide, "D-2")).toMatchObject({ status: "disagree", modelVerdict: "passes", printedVerdict: "fails", class: { value: "design" } });
    expect(row(wide, "D-2")?.why).toContain("the scheduled width 860 mm is itself short of the 888 mm clear");
    const limit = join(m, { ...PRINTED, tolerance: "50 mm", rows: [{ mark: "D-3", value: "890 mm" }] });
    expect(row(limit, "D-3")).toMatchObject({ status: "disagree", modelVerdict: "fails", printedVerdict: "passes", class: { value: "design" } });
    expect(row(limit, "D-3")?.why).toContain("the scheduled width 890 mm is at the limit of the 888 mm clear");
  });

  it("reads an imperial printed width, and the tolerance in any length unit", () => {
    const imperial = join(m, { ...PRINTED, tolerance: "1/8\"", rows: [{ mark: "D-1", value: "2'-11 7/16\"" }] });
    expect(row(imperial, "D-1")).toMatchObject({ status: "agree", printedLength: "900 mm" });
  });

  it("refuses a rule it can't join and a tolerance with no unit, in words", () => {
    expect(withPackSet(set, () => printedColumnJoin(m, { ...PRINTED, rule: RULE_IDS.doorRatingMismatch }))).toEqual({
      refused: `A printed column can be joined to ${RULE_IDS.exitClearWidth} so far, not "${RULE_IDS.doorRatingMismatch}".`,
    });
    expect(withPackSet(set, () => printedColumnJoin(m, { ...PRINTED, tolerance: "1" }))).toEqual({ refused: 'The tolerance "1" isn\'t a length of 0 or more with its unit, such as "1 mm" or "1/8\\"".' });
    expect(withPackSet(set, () => printedColumnJoin(m, { ...PRINTED, calls: [{ mark: "D-2", class: "model", why: "a" }, { mark: " D-2 ", class: "rule", why: "b" }] }))).toEqual({
      refused: "Two calls name mark D-2; give one call per mark.",
    });
  });
});

describe("the openings.printed_column read", () => {
  const m = model();
  const read = (input: unknown, scope?: { holdsAll(kind: string): boolean }) =>
    withPackSet(set, () => (OPENINGS_READS.find((r) => r.id === "openings.printed_column")!.run as (m: ModelState, i: unknown, s?: unknown) => unknown)(m, input, scope));

  it("is listed, and returns what the entry point does", () => {
    expect(OPENINGS_READ_IDS).toContain("openings.printed_column");
    expect(read(PRINTED, { holdsAll: () => true })).toEqual(withPackSet(set, () => openings.printedColumn(m, PRINTED)));
    expect(OPENINGS_SCRIPT_ENTRIES.map((e) => e.name)).toContain("openings.printedColumn");
  });

  it("refuses reads that don't hold every door or the exit table, and a misspelt field", () => {
    expect(read(PRINTED, { holdsAll: (k) => k !== "opening" })).toEqual({ refused: 'This script\'s reads don\'t hold every door, so it can\'t tell a printed mark with no door from one outside the reads. Add "opening" to reads.kinds.' });
    expect(read(PRINTED, { holdsAll: (k) => k !== "service_catalog" })).toEqual({ refused: 'This script\'s reads don\'t hold the exit table the rule reads. Add "service_catalog" to reads.kinds.' });
    expect(read({ ...PRINTED, colum: "WIDTH" }, { holdsAll: () => true })).toMatchObject({ refused: expect.stringContaining("openings.printed_column input") });
    expect(read({ ...PRINTED, source: " " }, { holdsAll: () => true })).toMatchObject({ refused: expect.stringContaining("where the printed values come from") });
  });
});

describe("other printed columns with supplied rule verdicts", () => {
  const m = model();
  const verdict = { elementId: "D-1", modelValue: "A", printedValue: "B", modelVerdict: "passes", printedVerdict: "fails" } as const;
  const input = {
    ...PRINTED, column: "TYPE", tolerance: "exact", rule: "example.type", rows: [{ mark: "D-1", value: "B" }],
    supplied: { source: "Synthetic type matrix", verdicts: [verdict] },
  };

  it("joins by mark and element, preserves source and allows an explicit rule call", () => {
    const j = join(m, input);
    expect(j.verdictSource).toBe("Synthetic type matrix");
    expect(row(j, "D-1")).toMatchObject({ status: "disagree", modelVerdict: "passes", printedVerdict: "fails", class: { value: "model" } });
    expect(row(join(m, { ...input, calls: [{ mark: "D-1", class: "rule", why: "wrong table" }] }), "D-1")?.class).toMatchObject({ value: "rule", by: "person" });
    const check = (v: Partial<SuppliedVerdict>) => row(join(m, { ...input, supplied: { ...input.supplied, verdicts: [{ ...verdict, ...v }] } }), "D-1");
    expect(check({ modelValue: "B" })?.class?.value).toBe("design");
    expect(check({ modelValue: "B", printedVerdict: "passes" })?.status).toBe("agree");
    expect(check({ modelVerdict: null })?.status).toBe("not_checked");
    expect(check({ printedValue: "C" })?.status).toBe("not_checked");
    expect(check({ elementId: "D-2" })?.status).toBe("not_checked");
  });

  it("never substitutes supplied verdicts for the saved exit table or guesses between duplicates", () => {
    expect(printedColumnJoin(m, { ...input, rule: RULE_IDS.exitClearWidth })).toHaveProperty("refused");
    expect(printedColumnJoin(m, { ...input, supplied: { ...input.supplied, verdicts: [verdict, verdict] } })).toHaveProperty("refused");
  });
});
