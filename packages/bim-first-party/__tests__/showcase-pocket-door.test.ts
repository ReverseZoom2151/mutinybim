/**
 * @jest-environment node
 *
 * The Showcase shows a pocket door (idea bank #394): D201 in the Level 2 core
 * wall slides into a pocket in that wall. A-103's Door Schedule reads
 * "Pocket, sliding to right", and A-102's plan draws the pocket dashed on the
 * side it slides to, clear of the receptacle at 6 ft and the wet-wall tee at
 * 21 ft along that wall.
 */
import { scheduleV2Paper, type PlanGraphic, type ViewElement } from "@permitzip/bim-kernel";
import { DOOR_PLAN_GRAPHICS, DOOR_POCKET_KEY } from "@permitzip/bim-pack-architecture";
import { createShowcaseDemoModel } from "../src/seed";

const FT = 304.8;
type Poly = Extract<PlanGraphic, { form: "polyline" }>;

describe("Showcase pocket door D201", () => {
  const model = createShowcaseDemoModel("pocket-door");
  const door = model.elements["d-201"];

  it("is a sliding door with the pocket flag", () => {
    expect(door?.kind).toBe("opening");
    expect((door as { values?: Record<string, unknown> }).values?.[DOOR_POCKET_KEY]).toBe(true);
  });

  it("reads Pocket in A-103's Door Schedule", () => {
    const view = model.elements["view-sched-doors"] as ViewElement;
    const paper = scheduleV2Paper(model, view.props!.scheduleV2!);
    if (paper.kind !== "list") throw new Error("expected a list schedule");
    const { rows } = paper.table.evaluated;
    const row = rows.find((r) => r.includes("D201"));
    expect(row).toContain("Pocket, sliding to right");
  });

  it("draws its pocket inside the core wall, north of the door and clear of what else the wall holds", () => {
    const graphics = DOOR_PLAN_GRAPHICS.planGraphics(door!, { elements: model.elements, scale: 100, levelId: "L2", detail: "medium", drawing: "view", lookingUp: false, connectedTo: () => null }) ?? [];
    const pockets = graphics.filter((g): g is Poly => g.form === "polyline" && g.closed && g.dash === "dashed");
    expect(pockets).toHaveLength(1);
    // The core wall runs north along x = 18 ft; D201 is 3 ft wide, centred 10 ft along it.
    const xs = pockets[0]!.points.map((p) => p.x);
    const ys = pockets[0]!.points.map((p) => p.y);
    // Inside the wall's thickness...
    expect(Math.min(...xs)).toBeGreaterThan(18 * FT - 100);
    expect(Math.max(...xs)).toBeLessThan(18 * FT + 100);
    // ...north of the door (it slides right, so the pocket starts at 11'-6"), short of the receptacle at 16 ft.
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(11.5 * FT - 1);
    expect(Math.max(...ys)).toBeLessThan(16 * FT);
  });
});
