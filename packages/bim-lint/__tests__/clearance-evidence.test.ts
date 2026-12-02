import { asElementId } from "@permitzip/bim-kernel";
import { measureIn } from "@permitzip/bim-units";
import { measureClearanceEvidence } from "../src";
import { config, engineFor, FT, Model, RETURN, ROOF_ELEVATION, SUPPLY } from "./fixtures";

const rect = { shape: "rect", width: 200, height: 600 } as const;
const point = (y: number) => [[0, y / FT], [10, y / FT]] as const;
function pair(y: number) {
  const m = new Model();
  m.duct("supply", SUPPLY, point(0), 9, rect);
  m.duct("return", RETURN, point(y), 9, rect);
  return m;
}

test("overlapping broad-phase boxes can enclose ducts with a measured gap", () => {
  const { head } = pair(220);
  const found = measureClearanceEvidence(head.elements, "supply-s1", "return-s1");
  expect(found).toMatchObject({
    kind: "native-solids", basis: "straight-rectangular-lint-solids", boundsMeet: true, measurement: { kind: "gap" },
  });
  if (found.kind !== "native-solids") throw new Error("Missing measured geometry");
  expect(measureIn(found.measurement.length, "mm")).toBeCloseTo(20, 6);
  const findings = engineFor(head).check({ config: config({ ruleset: "coordination" }) });
  expect(findings.map(({ rule }) => rule)).toContain("clash-soft");
  expect(findings.map(({ rule }) => rule)).not.toContain("clash-hard");
});

test.each([[175, "overlap", 25], [200, "gap", 0], [1000, "gap", 800]] as const)(
  "rectangular bodies with %d mm between centres return a %s of %d mm",
  (y, kind, mm) => {
    const found = measureClearanceEvidence(pair(y).head.elements, "supply-s1", "return-s1");
    if (found.kind !== "native-solids") throw new Error("Missing measured geometry");
    expect(found.measurement.kind).toBe(kind);
    expect(measureIn(found.measurement.length, "mm")).toBeCloseTo(mm, 6);
    expect(found.boundsMeet).toBe(y < 1000);
  },
);

test("resolves each level before comparing two modelled solids", () => {
  const m = new Model();
  m.duct("supply", SUPPLY, point(0), 9000 / FT, rect);
  m.duct("return", RETURN, point(0), (9620 - ROOF_ELEVATION) / FT, rect, "lvl-roof");
  const found = measureClearanceEvidence(m.head.elements, "supply-s1", "return-s1");
  if (found.kind !== "native-solids") throw new Error("Missing measured geometry");
  expect(found.measurement.kind).toBe("gap");
  expect(measureIn(found.measurement.length, "mm")).toBeCloseTo(20, 6);
});

test.each([
  [220, { shape: "round", diameter: 200 }, true],
  [1000, { shape: "oval", width: 400, height: 200 }, false],
] as const)("returns only the broad-phase answer for a curved section at %d mm", (y, size, meet) => {
  const m = new Model();
  m.duct("supply", SUPPLY, point(0), 9, rect);
  m.duct("return", RETURN, point(y), 9, size);
  expect(measureClearanceEvidence(m.head.elements, "supply-s1", "return-s1")).toEqual({
    kind: "bounds-only", basis: "lint-broad-phase-boxes", boundsMeet: meet,
  });
});

test("withholds evidence for records the read cannot resolve or represent", () => {
  const { elements } = pair(220).head;
  const run = elements["return-s1"];
  if (run?.kind !== "run_segment") throw new Error("Missing fixture run");
  const read = (second: string, rows = elements) => measureClearanceEvidence(rows, "supply-s1", second);
  expect(read("constructor")).toEqual({ kind: "unread", elementId: "constructor", reason: "missing-element" });
  expect(read("return-s1", { ...elements, "return-s1": { ...run, levelId: asElementId("not-read") } }))
    .toEqual({ kind: "unread", elementId: "return-s1", reason: "missing-level" });
  expect(read("return-s1", { ...elements, "return-s1": { ...run, end: run.start } }))
    .toEqual({ kind: "unread", elementId: "return-s1", reason: "unreadable-geometry" });
  expect(read("return-s1", { ...elements, "return-s1": { ...run, end: { ...run.end, z: run.start.z + 100 } } }))
    .toEqual({ kind: "unsupported", elementId: "return-s1", reason: "unsupported-shape" });
  expect(read("lvl-1")).toEqual({ kind: "unsupported", elementId: "lvl-1", reason: "unsupported-shape" });
  expect(read("supply-s1")).toEqual({ kind: "unsupported", elementId: "supply-s1", reason: "same-element" });
});
