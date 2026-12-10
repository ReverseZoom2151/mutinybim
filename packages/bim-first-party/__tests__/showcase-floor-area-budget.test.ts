/**
 * @jest-environment node
 *
 * Showcase G-442: the Level 2 terrace slab against a stated programme. The
 * sheet's figures must be what the floor area budget check returns.
 */
import { buildSheetSceneFor, sceneToSvg } from "@permitzip/bim-kernel";
import { floorRoomCoverage } from "@permitzip/bim-kernel/spaces";
import { measure, measureIn } from "@permitzip/bim-units";
import { createShowcaseDemoModel } from "../src/seed";
import { SHOWCASE_TERRACE_BUDGET as B } from "../src/seed/showcase-floor-area-budget";

describe("Showcase G-442 terrace floor area budget", () => {
  const model = createShowcaseDemoModel("showcase-g442");
  const levels = Object.values(model.elements).filter((el) => el.kind === "level") as never[];
  const ft2 = (m: Parameters<typeof measureIn>[0]) => (measureIn(m, "mm2") / 304.8 ** 2).toFixed(2);

  it("checks the terrace within budget, with the figures the sheet gives", () => {
    const result = floorRoomCoverage((id) => model.elements[id], B.slabId, B.roomIds, levels, {
      targets: Object.entries(B.targetsFt2).map(([roomId, ft]) => ({ roomId, area: measure("area", ft, "ft2") })),
      reserve: measure("area", B.reserveFt2, "ft2"),
    });
    expect(result.status).toBe("checked");
    if (result.status !== "checked") return;
    const budget = result.budget!;
    expect(budget.status).toBe("within");
    expect([ft2(budget.floorArea), ft2(budget.targetArea), ft2(budget.reserve), ft2(budget.unprogrammedArea)]).toEqual(["84.17", "78.00", "4.00", "2.17"]);
    expect(budget.rooms.map((r) => [r.roomId, ft2(r.modelled!), ft2(r.difference!)])).toEqual([["sp-204", "80.00", "2.00"]]);
    expect([ft2(result.unclaimed.area), result.unclaimed.regionCount]).toEqual(["4.17", 2]);
  });

  it("prints the G-442 sheet with the budget", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-g442-floor-area-budget", { projectName: "MutinyBIM Showcase" })).replace(/ /g, " ");
    expect(svg).toContain("TERRACE FLOOR AREA BUDGET");
    expect(svg).toContain("unprogrammed 2.17");
    expect(svg).toContain("modelled 80.00");
  });
});
