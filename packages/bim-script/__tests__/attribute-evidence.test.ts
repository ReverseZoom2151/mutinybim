/** @jest-environment node */
import { building, type ScriptContext } from "../src";

const item = {
  id: "s1", kind: "architecture.stair", version: 3, widthMm: 1100,
  provenance: { basis: { maturity: "assumed", source: { kind: "person", ref: "Station 0" } } },
  valueBasis: { widthMm: { maturity: "observed" } },
};
const width = { elementId: item.id, key: "widthMm" };

test("an observed width does not clear a placeholder, and the same assumption propagates only once", () => {
  let current = item;
  const ctx = { model: { get: () => current } } as unknown as ScriptContext;
  const flight = building.evidenceResult(ctx, [width], ([v]) => Number(v));
  expect(flight.inputs.map((input) => input.basis?.maturity)).toEqual(["assumed", "observed"]);
  const exit = building.evidenceResult(ctx, [flight, flight], ([a, b]) => Math.min(Number(a), Number(b)));
  expect(exit.value).toBe(1100);
  expect(exit.weakest).toBe("assumed");
  expect(exit.assumptions).toHaveLength(1);
  current = { ...item, widthMm: 900 };
  expect(() => building.evidenceResult(ctx, [flight], () => 1)).toThrow(/input changed/);
});

test("unknown or missing evidence stays unranked and an absent field is refused", () => {
  for (const valueBasis of [{}, { widthMm: { maturity: "future.grade" } }]) {
    const ctx = { model: { get: () => ({ ...item, provenance: {}, valueBasis }) } } as unknown as ScriptContext;
    expect(building.evidenceResult(ctx, [width], ([v]) => v).weakest).toBeNull();
    expect(() => building.evidenceResult(ctx, [{ ...width, key: "typo" }], () => 1)).toThrow(/no readable attribute/);
  }
});
