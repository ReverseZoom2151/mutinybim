/**
 * @jest-environment node
 *
 * Showcase G-440: a grouped (`itemize: false`) schedule row with one locked
 * item. Editing the row's ZONE cell changes the other two and leaves the
 * locked one, instead of the whole row being refused after confirming.
 */
import { buildSheetSceneFor, sceneToSvg } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel } from "../src/seed";
import { SHOWCASE_GROUPED_ROW_SCHEDULE } from "../src/seed/showcase-grouped-row-locks";

describe("Showcase G-440 grouped row edit with a locked item", () => {
  const model = createShowcaseDemoModel("showcase-g440");

  it("lists the three markers on one row and prints the G-440 sheet", () => {
    expect(["zm-1", "zm-2", "zm-3"].map((id) => model.elements[id]?.kind)).toEqual(["part", "part", "part"]);
    const session = openScheduleWithFallback(model, SHOWCASE_GROUPED_ROW_SCHEDULE, { viewId: "view-sched-g440-zone-markers", revision: model.revision });
    expect(session.rows().rowCount).toBe(1);
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-g440-grouped-row-locks", { projectName: "MutinyBIM Showcase" })).replace(/ /g, " ");
    expect(svg).toContain("GROUPED ROW EDIT WITH A LOCKED ITEM");
    expect(svg).toContain("ZONE MARKERS (ONE ROW)");
  });

  it("plans the row edit for the two unlocked markers and says the locked one stays", () => {
    const session = openScheduleWithFallback(model, SHOWCASE_GROUPED_ROW_SCHEDULE, { viewId: "view-sched-g440-zone-markers", revision: model.revision });
    const plan = session.planEdit({ rowKey: session.rows().rowKeys[0]!, columnId: "zone_note", value: "West" });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.affectedElementIds).toEqual(["zm-1", "zm-3"]);
    expect(plan.confirm).toBe("Changes 2 of 3 items on this row. 1 is locked and stays as it is.");
  });
});
