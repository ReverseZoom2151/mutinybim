/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** E-173 (#5289): smoke detectors numbered in the order routes.visitOrder proposes from their panel. */
import { buildSheetSceneFor, buildViewScene, sceneToSvg, sheetProof, validateModel, type PartInstance } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "../src";
import { showcaseVisitOrderPlan, VISIT_ORDER_DEVICES, VISIT_ORDER_PLAN, VISIT_ORDER_SHEET } from "../src/seed/showcase-visit-order";
import { withShowcaseFixture } from "../testing/showcase";

installFirstPartyAddOns();
const showcase = withShowcaseFixture();
const FT = 304.8;
const words = (svg: string) => svg.replace(/&quot;/g, "\"").replace(/\u00a0/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("Showcase E-173: devices in a proposed visiting order", () => {
  it("marks the detectors SD-1 to SD-14 in the order routes.visitOrder proposes", () => {
    const model = showcase();
    const plan = showcaseVisitOrderPlan();
    expect(plan.method).toBe("improved");
    expect(plan.order).toHaveLength(VISIT_ORDER_DEVICES.length);
    plan.order.forEach((device, k) => {
      expect((model.elements[VISIT_ORDER_DEVICES[device]!.id] as PartInstance).mark).toBe(`SD-${k + 1}`);
    });
    // Square-run, centre to centre: 198 ft proposed against 230 ft nearest-first.
    expect(plan.total / FT).toBeCloseTo(198, 6);
    expect(plan.nearestFirstTotal / FT).toBeCloseTo(230, 6);
    expect(validateModel(model).filter((i) => i.elementIds.some((id) => String(id).startsWith("e173-")))).toEqual([]);
  });

  it("prints the marks on the plan and both lengths in the note", () => {
    const model = showcase();
    const plan = words(sceneToSvg(buildViewScene(model, VISIT_ORDER_PLAN).scene));
    for (let k = 1; k <= VISIT_ORDER_DEVICES.length; k++) expect(plan).toContain(`SD-${k} `);
    const sheet = words(sceneToSvg(buildSheetSceneFor(model, VISIT_ORDER_SHEET, { projectName: "Showcase" })));
    for (const text of ["DEVICES IN A PROPOSED VISITING ORDER", "198'-0\"", "230'-0\"", "32'-0\" LONGER", "DRAWS NO WIRING"]) expect(sheet).toContain(text);
    expect(sheetProof(model, VISIT_ORDER_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });
});
