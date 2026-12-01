/**
 * @jest-environment node
 *
 * Issue #257, part 2: the Mechanical add-on's duct check prints lengths in
 * the units the model is shown in (`settings.unitSystem`; feet and inches
 * when it has none), through the kernel's `lengthText`.
 *
 * Before the change a short duct read "seg-run-1 would be 99.0 mm, shorter
 * than the 150 mm minimum straight length" on every model, feet and inches
 * or not.
 */
import { validateModel, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { type DuctSegment } from "@permitzip/bim-pack-mechanical";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";

function demoWithShortDuct(): ModelState {
  const demo = createDemoModel("r257-mech");
  const run = demo.elements["seg-run-1"] as DuctSegment;
  // A 99 mm duct, shorter than the 150 mm minimum straight length.
  const short: BimElement = { ...run, end: { x: run.start.x + 99, y: run.start.y } };
  return { ...demo, elements: { ...demo.elements, [short.id]: short } };
}

function shortMessage(model: ModelState): string | undefined {
  return validateModel(model).find((i) => i.code === "min_straight_length" && i.elementIds.includes("seg-run-1" as BimElement["id"]))?.message;
}

describe("r257 mechanical notes in display units", () => {
  it("a duct shorter than the minimum straight length: feet and inches, or millimetres on a metric model", () => {
    const model = demoWithShortDuct();
    expect(shortMessage(model)).toBe(`seg-run-1 would be 0'-3 7/8", shorter than the 0'-5 15/16" minimum straight length`);
    expect(shortMessage({ ...model, settings: { ...model.settings, unitSystem: "metric" } })).toBe("seg-run-1 would be 99 mm, shorter than the 150 mm minimum straight length");
  });

  it("the minimum reads rounded up, as the kernel prints it: a duct as long as the text says passes", () => {
    // 150 mm to the nearest 1/16" is 5 7/8" (149.2 mm), still too short; the sentence says 5 15/16".
    const demo = createDemoModel("r257-mech-advice");
    const run = demo.elements["seg-run-1"] as DuctSegment;
    const advised: BimElement = { ...run, end: { x: run.start.x + (5 + 15 / 16) * 25.4, y: run.start.y } };
    expect(shortMessage({ ...demo, elements: { ...demo.elements, [advised.id]: advised } })).toBeUndefined();
  });
});
