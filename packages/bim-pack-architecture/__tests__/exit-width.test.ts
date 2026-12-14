/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { measure, measureIn } from "@permitzip/bim-units";
import { evaluateExitWidth, type ExitWidthSpec } from "../src";

const mm = (value: number) => measure("length", value, "mm");
const reading = (value: number) => ({ value: mm(value), verified: true, source: "Synthetic survey" });
const criteria = {
  source: "Synthetic worksheet 69", maxCreditShare: 0.5, maxRise: mm(175), minRun: mm(270),
  qualifyingStairPerPerson: mm(7), otherStairPerPerson: mm(9), levelPerPerson: mm(5.5),
};
const stair = { id: "A", kind: "stair" as const, minimum: mm(1050), rise: reading(175), run: reading(270), clearWidth: reading(1130) };
const level = { id: "B", kind: "level" as const, minimum: mm(900), clearWidth: reading(980) };
const spec: ExitWidthSpec = {
  criteria, exits: [stair, level],
  scenarios: [{ name: "Day", occupants: 160, assigned: { A: 80, B: 80 } }, { name: "Event", occupants: 320, assigned: { A: 170, B: 150 } }],
};
const first = (exit: ExitWidthSpec["exits"][number]) => evaluateExitWidth({ ...spec, exits: [exit, level] }).scenarios[0]!.rows[0]!;

it("uses the inclusive stair thresholds, checks minimum separately and caps each exit by its scenario share", () => {
  const [day, event] = evaluateExitWidth(spec).scenarios;
  // 80 people × 7 mm/person = 560 mm. The minimum controls physical width, not the credit.
  expect(day?.rows[0]).toMatchObject({ factor: "qualifying stair", demand: mm(560), required: mm(1050), credited: mm(560), status: "met" });
  expect(day?.rows[1]).toMatchObject({ factor: "level", demand: mm(440), required: mm(900), credited: mm(440) });
  expect(day?.status).toBe("met");
  expect(event?.rows[0]).toMatchObject({ demand: mm(1190), cap: mm(1120), credited: mm(1120), status: "shortfall" });
  expect(event?.status).toBe("shortfall");
  expect(first({ ...stair, rise: reading(176) }).factor).toBe("other stair");
  expect(first({ ...stair, run: reading(269) }).perPerson).toEqual(mm(9));
  expect(first({ ...stair, clearWidth: reading(1049) })).toMatchObject({ credited: mm(0), status: "shortfall" });
  expect(measureIn(first({ ...stair, clearWidth: { ...reading(0), value: measure("length", 4, "ft") } }).credited!, "mm")).toBeCloseTo(560);
});

it("leaves missing or unverified inputs unknown and does not award nominal width", () => {
  for (const exit of [
    { ...stair, rise: { ...reading(175), verified: false } },
    { ...stair, run: { ...reading(270), source: "" } },
    { id: "A", kind: "stair" as const, minimum: mm(1050) },
  ]) {
    expect(first(exit)).toMatchObject({ factor: "unknown", demand: null, required: null, credited: null, status: "unknown", message: expect.stringContaining("credited width unknown") });
  }
  expect(first({ ...stair, clearWidth: { ...reading(1130), verified: false } })).toMatchObject({ required: mm(1050), credited: null, status: "unknown" });
});

it("refuses duplicate exits, bad allocations, units and unsupported criteria", () => {
  expect(() => evaluateExitWidth({ ...spec, exits: [stair, stair] })).toThrow("distinct");
  expect(() => evaluateExitWidth({ ...spec, scenarios: [{ name: "Day", occupants: 160, assigned: { A: 80, B: 79 } }] })).toThrow("exactly 160");
  expect(() => evaluateExitWidth({ ...spec, criteria: { ...criteria, source: " " } })).toThrow("source");
  expect(() => evaluateExitWidth({ ...spec, criteria: { ...criteria, maxCreditShare: 1.1 } })).toThrow("maxCreditShare");
  expect(() => first({ ...stair, minimum: measure("area", 1, "m2") })).toThrow("length");
});
