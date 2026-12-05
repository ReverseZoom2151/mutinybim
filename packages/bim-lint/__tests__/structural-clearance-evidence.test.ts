import { asElementId, withUpgradePolicy, type RunSize } from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import { measureClearanceEvidence } from "../src";
import { FT, Model, SUPPLY } from "./fixtures";

const rect = { shape: "rect", width: 600, height: 300 } as const;
const outline = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }];
function fixture(centre = 3150, duct: RunSize = rect, insulation?: "wrap" | "liner", holes?: (typeof outline)[]) {
  return withUpgradePolicy(() => true, () => {
    const model = new Model();
    model.ok({ type: "update_level", levelId: "lvl-roof", elevationMm: 3600 });
    model.ok({ type: "create_element", kind: "slab", elementId: "deck", levelId: "lvl-roof",
      placement: { kind: "area", outline, ...(holes ? { holes } : {}) }, size: { thicknessMm: 200 } });
    model.duct("duct", SUPPLY, [[1000 / FT, 1200 / FT], [3000 / FT, 1200 / FT]], centre / FT, duct);
    if (insulation) model.ok({ type: "set_run_insulation", elementId: "duct-s1", insulation: { kind: insulation, thicknessMm: 40 }, scope: "piece" });
    return model;
  });
}

const read = (model: Model) => measureClearanceEvidence(model.head.elements, "deck", "duct-s1");
const pair = { slabId: "deck", ductId: "duct-s1" };
function expectLength(model: Model, kind: "gap" | "overlap", mm: number, exterior: string) {
  const result = read(model);
  expect(result).toMatchObject({ kind: "native-solids", basis: "flat-slab-straight-duct-lint-solids", boundsMeet: true,
    measurement: { kind }, pair: { ...pair, ductExterior: exterior } });
  if (result.kind !== "native-solids") throw new Error("Expected slab and duct solids.");
  expect(measureIn(result.measurement.length, "mm")).toBeCloseTo(mm, 6);
  expect(measureClearanceEvidence(model.head.elements, "duct-s1", "deck")).toEqual(result);
}

test("uses the slab's lower face and models outside wrap but not inside liner in the gap", () => {
  // Slab underside is 3,600 - 200 = 3,400. Bare/liner top is 3,150 + 150 = 3,300.
  // Wrap adds 40 to the native outside top. The duct's oversized broad box still meets the slab.
  expectLength(fixture(), "gap", 100, "bare");
  expectLength(fixture(3150, rect, "wrap"), "gap", 60, "includes-wrap");
  expectLength(fixture(3150, rect, "liner"), "gap", 100, "unchanged-by-liner");
  // Move only the slab's level by 100. The same geometry now has a 160 mm gap.
  const high = fixture(3150, rect, "wrap");
  const before = high.head.elements["duct-s1"];
  high.ok({ type: "update_level", levelId: "lvl-roof", elevationMm: 3700 });
  expect(high.head.elements["duct-s1"]).toEqual(before);
  const shifted = read(high);
  expect(shifted).toMatchObject({ kind: "native-solids", measurement: { kind: "gap", length: { kind: "length", value: 0.16 } } });
});

test("distinguishes projected overlap from touching without overlap", () => {
  expectLength(fixture(3210, rect, "wrap"), "gap", 0, "includes-wrap");
  expectLength(fixture(3350, rect, "wrap"), "overlap", 140, "includes-wrap");
});

test("a wrapped round or oval duct has only broad bounds against a slab", () => {
  const round = { shape: "round", diameter: 300 } as const;
  const oval = { shape: "oval", width: 500, height: 250 } as const;
  for (const [at, shape, meet] of [[3300, round, true], [2500, oval, false]] as const) {
    expect(read(fixture(at, shape, "wrap"))).toEqual({ kind: "bounds-only", basis: "lint-broad-phase-boxes", boundsMeet: meet,
      pair: { ...pair, ductExterior: "includes-wrap" }, reason: "curved-duct" });
  }
});

test("withholds a precise gap for a perforated slab and an unread level or record", () => {
  const hole = [{ x: 800, y: 800 }, { x: 800, y: 1900 }, { x: 3200, y: 1900 }, { x: 3200, y: 800 }];
  expect(read(fixture(3350, rect, "wrap", [hole]))).toEqual({ kind: "bounds-only", basis: "lint-broad-phase-boxes", boundsMeet: true,
    pair: { ...pair, ductExterior: "includes-wrap" }, reason: "slab-footprint" });
  const model = fixture();
  const { "lvl-roof": _unread, ...withoutLevel } = model.head.elements;
  expect(measureClearanceEvidence(withoutLevel, "deck", "duct-s1")).toEqual({ kind: "unread", elementId: "deck", reason: "missing-level" });
  const { deck: _without, ...other } = model.head.elements;
  expect(measureClearanceEvidence(other, "deck", "duct-s1")).toEqual({ kind: "unread", elementId: "deck", reason: "missing-element" });
  const slab = model.head.elements.deck;
  if (slab?.kind !== "slab" || slab.placement?.kind !== "area") throw new Error("Expected a slab fixture.");
  const offset = { ...slab, placement: { ...slab.placement, offsetMm: 50 } };
  const bad = { ...slab, thickness: 0 };
  expect(measureClearanceEvidence({ ...model.head.elements, deck: offset }, "deck", "duct-s1")).toMatchObject({ kind: "unsupported", reason: "unsupported-shape" });
  expect(measureClearanceEvidence({ ...model.head.elements, deck: bad }, "deck", "duct-s1")).toMatchObject({ kind: "unread", reason: "unreadable-geometry" });
  expect(measureClearanceEvidence({ ...model.head.elements, other: { ...slab, id: asElementId("other") } }, "deck", "other"))
    .toMatchObject({ kind: "unsupported", reason: "unsupported-pair" });
});
