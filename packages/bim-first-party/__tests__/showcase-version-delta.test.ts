/**
 * @jest-environment node
 *
 * Sheet G-935 (#2274): the quantity change between two issues of the set, the
 * site before the C-101 storm network and after it, worked by the kernel
 * measure `cost.versionDelta` reads between saved versions. Quantities only:
 * the sheet prints no amount. The pipe lines read "reinforced concrete pipe",
 * not "pipe pipe" (#2656).
 */
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { VERSION_DELTA_SHEET, showcaseVersionDelta } from "../src/seed/showcase-version-delta";

const model = createShowcaseDemoModel();

describe("Showcase G-935: quantity change between issues", () => {
  it("measures the storm structures and pipes Issue 2 adds, each line with its elements", () => {
    const lines = showcaseVersionDelta(model);
    expect(lines.map((l) => l.label)).toEqual([
      "+1 manhole",
      "+1 outfall",
      "+2 storm inlet",
      '+98 ft of 15" reinforced concrete pipe',
      '+14 ft of 18" reinforced concrete pipe',
    ]);
    expect(lines.every((l) => !/pipe pipe/i.test(l.label))).toBe(true);
    expect(lines.find((l) => l.label.startsWith("+98"))?.contributors?.map((c) => c.elementId)).toEqual(["st-101-s1", "st-102-s1"]);
    expect(lines.find((l) => l.label === "+2 storm inlet")?.contributors?.map((c) => c.elementId)).toEqual(["ci-1", "ci-2"]);
  });

  it("prints the lines on G-935 with no amounts", () => {
    const sheet = model.elements[VERSION_DELTA_SHEET];
    expect(sheet).toMatchObject({ kind: "sheet", number: "G-935" });
    const table = model.elements["note-g935-version-change-table"];
    if (table?.kind !== "drawing_item") throw new Error("missing the G-935 table");
    const text = JSON.stringify(table);
    expect(text).toContain('+98 ft of 15\\" reinforced concrete pipe | Length');
    expect(text).toContain("+2 storm inlet | Count | CI-1, CI-2");
    expect(text).not.toMatch(/\$|USD/);
    const note = model.elements["note-g935-version-change"];
    expect(JSON.stringify(note)).toContain("cost.versionDelta");
  });
});
