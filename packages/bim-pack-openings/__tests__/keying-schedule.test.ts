/** @jest-environment node */
// 0.9.0 (#355, from Mike's idea bank: "A keying schedule as model records", first step): a keyset field on made-up
// hardware sets, and a keying schedule printed for five made-up doors. Every value is made up.
import { withPackSet } from "@permitzip/bim-pack";
import { PACK_READ_POINT, activePackSet, isPackRefusal } from "@permitzip/bim-kernel/packs";
import { evaluateFormSchedule, formTemplateSchema, type FormScheduleDefinition, type ModelState } from "@permitzip/bim-kernel";
import { HARDWARE_SET_FORM, HARDWARE_SET_KEY, HARDWARE_SET_SCHEMA, KEYING_FORM, keyingRows, openings, openingsShowcaseCommands } from "../src";
import { apply, door, emptyModel, level, openingsSet, refusal, saveSet, setValues, wall } from "./helpers/model";

const set = openingsSet();
const walls = [1, 2, 3, 4, 5].map((n) => wall(`W-${n}`, n));
const model = apply(set, emptyModel("keying-schedule"), [
  level,
  ...walls,
  saveSet("HW-A", { name: "Office lockset", keyset: "KS-A" }),
  saveSet("HW-B", { name: "Storeroom lockset", keyset: "KS-B" }),
  saveSet("HW-C", { name: "Passage set" }),
  // Marks out of order, so the schedule's own sort shows.
  door("D-3", "W-3"),
  door("D-1", "W-1"),
  door("D-5", "W-5"),
  door("D-2", "W-2"),
  door("D-4", "W-4"),
  setValues(["D-1", "D-2"], { [HARDWARE_SET_KEY]: "HW-A" }),
  setValues(["D-3"], { [HARDWARE_SET_KEY]: "HW-B" }),
  setValues(["D-4"], { [HARDWARE_SET_KEY]: "HW-C" }),
]);

const formOf = (m: ModelState, kind: string, template: unknown) => withPackSet(set, () => evaluateFormSchedule(m, { kind, template } as FormScheduleDefinition));

describe("the keyset field on a hardware set", () => {
  it("saves a keyset and keeps it on the record", () => {
    expect(HARDWARE_SET_SCHEMA.safeParse(saveSet("HW-9", { keyset: "KS-9" }).entry).success).toBe(true);
  });

  it("refuses a blank keyset or one longer than 40 characters", () => {
    expect(refusal(set, model, saveSet("HW-9", { keyset: "  " }))).not.toBeNull();
    expect(refusal(set, model, saveSet("HW-9", { keyset: "K".repeat(41) }))).not.toBeNull();
    expect(refusal(set, model, saveSet("HW-9", { keyset: 7 }))).not.toBeNull();
  });

  it("shows in the hardware-set form as KEYSET, after HANDED, and blank on a set that records none", () => {
    const cols = HARDWARE_SET_FORM.template!.body.columns.map((c) => c.heading);
    const at = cols.indexOf("KEYSET");
    expect(cols[at - 1]).toBe("HANDED");
    expect(cols.at(-1)).toBe("MECHANICAL LOCK");
    const form = formOf(model, HARDWARE_SET_FORM.kind, HARDWARE_SET_FORM.template);
    expect(form.grid.rows.map((r) => r[at])).toEqual(["KS-A", "KS-B", ""]);
  });
});

describe("the keying schedule for five doors", () => {
  const expected = [
    { elementId: "D-1", mark: "D-1", hardwareSet: "HW-A", keyset: "KS-A", note: null },
    { elementId: "D-2", mark: "D-2", hardwareSet: "HW-A", keyset: "KS-A", note: null },
    { elementId: "D-3", mark: "D-3", hardwareSet: "HW-B", keyset: "KS-B", note: null },
    { elementId: "D-4", mark: "D-4", hardwareSet: "HW-C", keyset: null, note: "no keyset recorded on the set" },
    { elementId: "D-5", mark: "D-5", hardwareSet: "", keyset: null, note: "no hardware set" },
  ];

  it("lists every door by mark with its set's keyset, and says why when there is none", () => {
    expect(withPackSet(set, () => keyingRows(model))).toEqual(expected);
  });

  it("prints as a form schedule the kernel accepts", () => {
    expect(() => formTemplateSchema.parse(KEYING_FORM.template)).not.toThrow();
    const form = formOf(model, KEYING_FORM.kind, KEYING_FORM.template);
    expect(form.problem).toBeNull();
    expect(form.title).toBe("KEYING SCHEDULE");
    expect(form.grid.rows).toEqual([
      ["D-1", "HW-A", "KS-A"],
      ["D-2", "HW-A", "KS-A"],
      ["D-3", "HW-B", "KS-B"],
      ["D-4", "HW-C", "(no keyset recorded on the set)"],
      ["D-5", "", "(no hardware set)"],
    ]);
  });

  it("follows a set's keyset when the set is saved again, and a door that names a set no longer saved", () => {
    const rekeyed = apply(set, model, [saveSet("HW-A", { name: "Office lockset", keyset: "KS-A2" }), setValues(["D-3"], { [HARDWARE_SET_KEY]: "HW-GONE" })]);
    const rows = withPackSet(set, () => keyingRows(rekeyed));
    expect(rows.map((r) => [r.mark, r.keyset ?? r.note])).toEqual([
      ["D-1", "KS-A2"],
      ["D-2", "KS-A2"],
      ["D-3", "set not saved in this model"],
      ["D-4", "no keyset recorded on the set"],
      ["D-5", "no hardware set"],
    ]);
  });

  it("is a script entry point and an add-on read with the same rows", () => {
    expect(withPackSet(set, () => openings.keyingSchedule(model))).toEqual(expected);
    const out = withPackSet(set, () => {
      const def = activePackSet().items(PACK_READ_POINT).find((r) => r.id === "openings.keying_schedule") as { run(m: ModelState, i: unknown, s?: unknown): unknown };
      return { all: def.run(model, {}), partial: def.run(model, {}, { holdsAll: (k: string) => k !== "service_catalog" }), bad: def.run(model, { mark: "D-1" }) };
    });
    expect(out.all).toEqual({ rows: expected });
    expect(isPackRefusal(out.partial) && out.partial.refused).toMatch(/service_catalog/);
    expect(isPackRefusal(out.bad) && out.bad.refused).toMatch(/openings\.keying_schedule input/);
  });
});

describe("the Showcase sheet", () => {
  it("places the keying schedule on OP-101 and gives two of its three sets a keyset", () => {
    const base = apply(set, emptyModel("keying-showcase"), [level]);
    const cmds = openingsShowcaseCommands({ levelId: "L1", elements: base.elements });
    const shown = apply(set, base, cmds);
    const view = shown.elements["op-view-keying"] as { props?: { formSchedule?: { kind: string } } } | undefined;
    expect(view?.props?.formSchedule?.kind).toBe(KEYING_FORM.kind);
    expect(cmds.some((c) => c.type === "place_viewport" && c.viewId === "op-view-keying" && c.sheetId === "op-sheet")).toBe(true);
    expect(withPackSet(set, () => keyingRows(shown)).map((r) => [r.mark, r.keyset ?? r.note])).toEqual([
      ["OP-1", "KS-A"],
      ["OP-2", "KS-B"],
      ["OP-3", "no keyset recorded on the set"],
    ]);
  });
});
