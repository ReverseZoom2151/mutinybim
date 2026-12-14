/** @jest-environment node */
/**
 * Idea 326: a rated door's vision lite area against the largest lite area the rating table saved in the model allows
 * for its wall's rating. Every number here is made up and matches no building code.
 */
import { runPackLint } from "@permitzip/bim-pack";
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { LITE_AREA_KEY, OPENINGS_PARAMETER_SET, RATING_TABLE_SCHEMA, RULE_BASIS, RULE_IDS } from "../src";
import { TEST_RATING_TABLE, saveTable } from "./fixtures/rating-table";
import { apply, door, emptyModel, level, openingsSet, recordIdOf, refusal, saveSet, setValues, wall, withElement } from "./helpers/model";

const set = openingsSet();
const R = RULE_IDS;
const RT = recordIdOf("openings.rating_table", "test-only-rating-table");

/** A made-up table with the lite column: 1 h walls allow 0.5 m², 2 h walls 0.1 m². */
const LITE_TABLE = {
  ...TEST_RATING_TABLE,
  columns: [...TEST_RATING_TABLE.columns, { key: "max_lite_area", label: "Largest vision lite", unit: "m2" }],
  rows: [
    [1, 0.6, 0.5],
    [2, 1.25, 0.1],
  ],
};

/** D-1, rated 45 min, in the 1-hour wall W-1, with a closer-and-latch set so only the lite rules can speak. */
function oneDoor(lite: unknown, table: Record<string, unknown> = LITE_TABLE, wallHours = 1): ModelState {
  return apply(set, emptyModel("openings-vision-lite"), [
    level,
    wall("W-1", 0, { values: { "arch.fire_resistance": wallHours } }),
    door("D-1", "W-1", { "arch.fire_rating": wallHours === 1 ? "45 min" : "90 min", "architecture.door_operation": "SINGLE_SWING_LEFT", "architecture.door_handing": "LH", ...(lite === undefined ? {} : { [LITE_AREA_KEY]: lite }) }),
    saveSet("HW-1"),
    setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
    saveTable(table),
  ]);
}

const findings = (m: ModelState) => runPackLint(m, set).filter((f) => f.rule.startsWith("openings."));
const rules = (m: ModelState) => findings(m).map((f) => f.rule).sort();

describe("the vision lite area field", () => {
  it("is an area in m² on doors, under Openings", () => {
    const p = OPENINGS_PARAMETER_SET.parameters.find((x) => x.key === LITE_AREA_KEY);
    expect(p).toMatchObject({ key: "openings.lite_area", classes: ["arch.door"], valueType: "quantity", kind: "area", unit: "m2", group: "Openings" });
    expect(p?.description).toContain("Blank is not known, never no lite");
  });
});

describe("openings.vision_lite_area", () => {
  it.each([
    [0.8, [R.visionLiteArea]],
    [0.51, [R.visionLiteArea]],
    [0.5, []],
    [0.2, []],
    [0, []],
  ])("a %s m² lite in a 1-hour wall that allows 0.5 m²", (lite, want) => {
    expect(rules(oneDoor(lite))).toEqual(want);
  });

  it("names the door, the wall, both areas and the table, within 160 characters", () => {
    const [f] = findings(oneDoor(0.8));
    expect(f?.severity).toBe("error");
    expect(f?.elementIds).toEqual(["D-1", "W-1", RT].sort());
    expect(f?.message).toBe("D-1: vision lite area 0.8 m² is over the 0.5 m² that Test-only rating table allows in wall W-1 (1-hour).");
    expect(f!.message.length).toBeLessThanOrEqual(160);
  });

  it("reads the limit for the door's own wall rating", () => {
    expect(rules(oneDoor(0.2, LITE_TABLE, 2))).toEqual([R.visionLiteArea]);
  });

  it("converts a limit written in another area unit", () => {
    // 5 ft² is about 0.4645 m².
    const ft2 = { ...LITE_TABLE, columns: [...TEST_RATING_TABLE.columns, { key: "max_lite_area", label: "Largest vision lite", unit: "ft2" }], rows: [[1, 0.6, 5], [2, 1.25, 1]] };
    expect(rules(oneDoor(0.46, ft2))).toEqual([]);
    expect(rules(oneDoor(0.47, ft2))).toEqual([R.visionLiteArea]);
  });

  it("leaves a door with no lite area written unchecked, never passed as no lite", () => {
    // No finding either way: blank is not known. The README and the field's description say so.
    expect(rules(oneDoor(undefined))).toEqual([]);
  });

  it("compares nothing in an unrated wall", () => {
    const m = apply(set, emptyModel("openings-vision-lite-unrated"), [level, wall("W-1", 0), door("D-1", "W-1", { [LITE_AREA_KEY]: 4 }), saveSet("HW-1"), setValues(["D-1"], { "openings.hardware_set": "HW-1" }), saveTable(LITE_TABLE)]);
    expect(rules(m)).toEqual([]);
  });

  it("goes silent where the rating check can't run, which rating_not_checked reports", () => {
    expect(rules(oneDoor(0.8, LITE_TABLE, 3))).toEqual([R.ratingNotChecked]);
    expect(RULE_BASIS["openings.rating_not_checked"].notChecked?.standsFor).toContain(R.visionLiteArea);
  });
});

describe("openings.vision_lite_not_checked", () => {
  it("a lite written against a table with no lite column says the table sets no limit", () => {
    const [f, ...rest] = findings(oneDoor(0.3, TEST_RATING_TABLE as unknown as Record<string, unknown>));
    expect(rest).toEqual([]);
    expect(f?.rule).toBe(R.visionLiteNotChecked);
    expect(f?.severity).toBe("info");
    expect(f?.elementIds).toEqual(["D-1", "W-1", RT].sort());
    expect(f?.message).toBe("D-1: vision lite area not checked; rating table Test-only rating table has no max_lite_area column for the 1-hour wall W-1.");
  });

  it("a door with no lite (0) against a table with no lite column has nothing to check", () => {
    expect(rules(oneDoor(0, TEST_RATING_TABLE as unknown as Record<string, unknown>))).toEqual([]);
  });

  it("rows for one wall that disagree on the limit stop the check", () => {
    const split = { ...LITE_TABLE, rows: [[1, 0.6, 0.5], [1, 0.6, 0.4], [2, 1.25, 0.1]] };
    const [f] = findings(oneDoor(0.45, split));
    expect([f?.rule, f?.message]).toEqual([R.visionLiteNotChecked, "D-1: vision lite area not checked; rating table Test-only rating table: rows for a 1 h wall disagree on max_lite_area."]);
  });

  it("a lite area stored by hand that isn't an area of 0 or more doesn't read", () => {
    const m = oneDoor(0.2);
    const d = m.elements["D-1"] as BimElement & { values: Record<string, unknown> };
    const [f] = findings(withElement(m, { ...d, values: { ...d.values, [LITE_AREA_KEY]: -1 } } as BimElement));
    expect([f?.rule, f?.message]).toEqual([R.visionLiteNotChecked, 'D-1: vision lite area not checked; "-1" doesn\'t read as an area of 0 or more.']);
  });

  it("is a life-safety \"not checked\" that stands for the lite rule", () => {
    expect(RULE_BASIS["openings.vision_lite_not_checked"]).toMatchObject({ tier: "life_safety", notChecked: { standsFor: [R.visionLiteArea] } });
    expect(RULE_BASIS["openings.vision_lite_area"].tier).toBe("life_safety");
  });
});

describe("the rating table's lite column", () => {
  it("parses with the column, and without it", () => {
    expect(RATING_TABLE_SCHEMA.safeParse(LITE_TABLE).success).toBe(true);
    expect(RATING_TABLE_SCHEMA.safeParse(TEST_RATING_TABLE).success).toBe(true);
  });

  it("refuses a lite column that isn't an area, or a cell that isn't one", () => {
    const hours = { ...LITE_TABLE, columns: [...TEST_RATING_TABLE.columns, { key: "max_lite_area", label: "Largest vision lite", unit: "h" }] };
    expect(refusal(set, emptyModel("m"), saveTable(hours))).toMatch(/column max_lite_area is in \\?"h\\?", which isn't an area/);
    expect(refusal(set, emptyModel("m"), saveTable({ ...LITE_TABLE, rows: [[1, 0.6, -1]] }))).toContain("column max_lite_area, row 1: the largest vision lite area must be an area of 0 or more");
    expect(refusal(set, emptyModel("m"), saveTable({ ...LITE_TABLE, rows: [[1, 0.6, null]] }))).toContain("column max_lite_area, row 1");
  });
});

describe("saved wall and exit-enclosure criteria", () => {
  const table = {
    ...LITE_TABLE,
    columns: [...LITE_TABLE.columns,
      { key: "required_glazing_type", label: "Glass" },
      { key: "max_temperature_rise", label: "Rise", unit: "K" },
      { key: "exit_required_glazing_type", label: "Exit glass" },
      { key: "exit_max_temperature_rise", label: "Exit rise", unit: "delta_degF" },
      { key: "exit_max_lite_area", label: "Exit lite", unit: "mm2" },
    ],
    rows: [[1, 0.6, 0.5, "A", 18, "A", 18, 200000]],
  };
  function sample(glass: string | null, rise: number | null, exit: string | null = "YES", area = 0.2, entry: Record<string, unknown> = table) {
    return apply(set, oneDoor(area, entry), [setValues(["D-1"], {
      "openings.glazing_type": glass, "openings.temperature_rise": rise, "openings.exit_enclosure": exit,
    })]);
  }

  it("uses temperature differences and square millimetres, including equality, only on the designated enclosure", () => {
    expect(rules(sample("A", 10))).toEqual([]);
    expect(rules(sample("B", 11, "YES", 0.21))).toEqual([R.glazingType, R.temperatureRise, R.visionLiteArea]);
    expect(rules(sample("A", 11, "NO", 0.21))).toEqual([]);
    expect(rules(sample("A", 19, "NO"))).toEqual([R.temperatureRise]);
    expect(rules(sample(null, 19, "NO", 0))).toEqual([R.temperatureRise]);
  });

  it("distinguishes unknown designation, missing fields and missing limits from a mismatch", () => {
    expect(rules(sample("A", 11, null))).toEqual([R.glazingNotChecked, R.temperatureNotChecked, R.visionLiteNotChecked]);
    expect(rules(sample(null, null))).toEqual([R.glazingNotChecked, R.temperatureNotChecked]);
    expect(rules(sample("A", 10, "NO", 0.2, LITE_TABLE))).toEqual([R.glazingNotChecked, R.temperatureNotChecked]);
    expect(rules(sample("A", 10, "YES", 0.2, LITE_TABLE))).toEqual([R.glazingNotChecked, R.temperatureNotChecked, R.visionLiteNotChecked]);
    expect(rules(sample("B", 19, null))).toContain(R.temperatureRise);
  });

  it("preserves a proven wall mismatch when exit rows conflict, regardless of order", () => {
    const rows = [...table.rows, [1, 0.6, 0.5, "A", 18, "B", 36, 200000]];
    for (const order of [rows, [...rows].reverse()]) {
      const result = findings(sample("A", 19, "YES", 0.2, { ...table, rows: order }));
      expect(result.map(f => f.rule).sort()).toEqual([R.glazingNotChecked, R.temperatureNotChecked, R.temperatureRise].sort());
      for (const f of result) expect(f.elementIds).toEqual(["D-1", "W-1", RT].sort());
    }
  });

  it("refuses empty designations, negative ratings and unrelated units before saving", () => {
    for (const [index, bad] of [[3, " "], [4, -1], [5, 5], [6, null]] as const) {
      expect(RATING_TABLE_SCHEMA.safeParse({ ...table, rows: [table.rows[0]!.map((v, i) => i === index ? bad : v)] }).success).toBe(false);
    }
    expect(RATING_TABLE_SCHEMA.safeParse({ ...table, columns: table.columns.map((c, i) => i === 4 ? { ...c, unit: "mm" } : c) }).success).toBe(false);
  });
});
