/**
 * @jest-environment node
 *
 * Issue #257, part 2: the Structural add-on's load-path problems print
 * lengths in the units the model is shown in (`settings.unitSystem`; feet
 * and inches when it has none), through the kernel's `lengthText`.
 *
 * Before the change a unit past its beam's end read "RTU-1 stands 100.00 ft
 * along B2, past its end" on every model.
 */
import { asElementId, type ModelState } from "@permitzip/bim-kernel";
import { structuralLoadPath } from "../src";
import { twoBayFrame } from "./two-bay-frame";

const FT = 304.8;

function pastItsEnd(model: ModelState): string[] {
  return structuralLoadPath(model).problems.filter((p) => /past its end/.test(p));
}

describe("r257 structural notes in display units", () => {
  it("a unit set past its beam's end: feet and inches, or millimetres on a metric model", () => {
    const model = twoBayFrame({ rtuHost: { kind: "element", elementId: asElementId("B2"), stationMm: 100 * FT } });
    expect(pastItsEnd(model)).toEqual([`RTU-1 stands 100'-0" along B2, past its end; it is taken at the end`]);
    expect(pastItsEnd({ ...model, settings: { ...model.settings, unitSystem: "metric" } })).toEqual(["RTU-1 stands 30 480 mm along B2, past its end; it is taken at the end"]);
  });
});
