/** @jest-environment node */
/**
 * Idea 237, first step: take two registers and a join key and print agree, differ and one-side-only. The
 * fixture plants one row of each kind, as the idea asks, plus the cases a join has to be honest about.
 */
import { checks, type ScriptContext } from "../src";

const ctx = { edit: () => undefined } as unknown as ScriptContext;
const compare = (spec: Parameters<typeof checks.compareRegisters>[1]) => checks.compareRegisters(ctx, spec);

describe("checks.compareRegisters", () => {
  const model = [
    { mark: "D101", width: 900, rating: "45 min" },
    { mark: "D102", width: 900, rating: "20 min" },
    { mark: "D103", width: 1000, rating: "" },
  ];
  const sheet = [
    { mark: "D101", width: "900", rating: " 45 min " },
    { mark: "D102", width: 900, rating: "45 min" },
    { mark: "D104", width: 900, rating: "NR" },
  ];

  it("sorts one planted row of each kind: agree, differ, only in one register", () => {
    const r = compare({ a: { name: "model", rows: model }, b: { name: "door schedule", rows: sheet }, key: "mark" });
    expect(r.agree).toEqual(["D101"]);
    expect(r.differ).toEqual(["D102"]);
    expect(r.differences).toEqual([{ key: "D102", field: "rating", a: "20 min", b: "45 min" }]);
    expect(r.onlyA).toEqual(["D103"]);
    expect(r.onlyB).toEqual(["D104"]);
    expect(r.fields).toEqual(["rating", "width"]);
    expect(r.summary).toBe("model against door schedule by mark: 1 agree, 1 differ, 1 only in model, 1 only in door schedule. Check each against the sheet: neither register is the authority.");
  });

  it("keeps nothing written apart from a written value, and blank text equal to a missing cell", () => {
    const r = compare({ a: { rows: [{ tag: "P1", amps: "" }, { tag: "P2", amps: 0 }] }, b: { rows: [{ tag: "P1" }, { tag: "P2" }] }, key: "tag", fields: ["amps"] });
    expect(r.agree).toEqual(["P1"]);
    expect(r.differences).toEqual([{ key: "P2", field: "amps", a: 0, b: null }]);
  });

  it("equal totals prove nothing: same count, two swapped values, both found", () => {
    const r = compare({ a: { rows: [{ k: "1", v: "horn" }, { k: "2", v: "speaker" }] }, b: { rows: [{ k: "1", v: "speaker" }, { k: "2", v: "horn" }] }, key: "k" });
    expect(r.differ).toEqual(["1", "2"]);
    expect(r.agree).toEqual([]);
  });

  it("joins on several key columns, in order", () => {
    const r = compare({
      a: { rows: [{ panel: "LP-1", poles: "1,3", amps: 20 }] },
      b: { rows: [{ panel: "LP-1", poles: "1,3", amps: 0 }] },
      key: ["panel", "poles"],
    });
    expect(r.differences).toEqual([{ key: "LP-1 / 1,3", field: "amps", a: 20, b: 0 }]);
  });

  it("lists a repeated key and a row with no key, and joins neither", () => {
    const r = compare({ a: { rows: [{ m: "A", x: 1 }, { m: "A", x: 2 }, { x: 3 }] }, b: { rows: [{ m: "A", x: 1 }] }, key: "m" });
    expect(r.duplicatesA).toEqual(["A"]);
    expect(r.unkeyedA).toBe(1);
    expect([r.agree, r.differ, r.onlyA, r.onlyB]).toEqual([[], [], [], []]);
    expect(r.summary).toBe("a against b by m: 0 agree, 0 differ, 0 only in a, 0 only in b, 1 key repeated in one register, not joined, 1 row with no m, not joined. Check each against the sheet: neither register is the authority.");
  });

  it("refuses an option it doesn't read, and a missing key", () => {
    expect(() => compare({ a: { rows: [] }, b: { rows: [] }, key: "m", keys: ["m"] } as never)).toThrow('Unknown checks.compareRegisters option "keys"');
    expect(() => compare({ a: { rows: [] }, b: { rows: [] }, key: "" })).toThrow("needs key");
  });
});

it("does not collapse a composite key when a panel label contains the separator", () => {
  const r = compare({
    a: { rows: [{ panel: "A / B", pole: "C", amps: 20 }] },
    b: { rows: [{ panel: "A", pole: "B / C", amps: 20 }] },
    key: ["panel", "pole"],
  });
  expect(r.agree).toEqual([]);
  expect(r.onlyA).toHaveLength(1);
  expect(r.onlyB).toHaveLength(1);
  expect(r.onlyA).not.toEqual(r.onlyB);
});

it("refuses false agreement on absent or inherited columns", () => {
  const spec = { a: { rows: [{ mark: "1", width: 5 }] }, b: { rows: [{ mark: "1", rating: 5 }] }, key: "mark" };
  expect(() => compare(spec)).toThrow(/No comparable cells/);
  expect(() => compare({ ...spec, fields: ["constructor"] })).toThrow(/No comparable cells/);
  expect(() => compare({ ...spec, fields: ["mark"] })).toThrow(/non-key/);
});
