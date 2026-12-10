/**
 * @jest-environment node
 *
 * Showcase G-441: the two return-air flex runs whose measured gap to the
 * structure clears 2 in. only on the 12-sided measure. The clash check reports
 * each as a range instead of passing it, and the sheet names both.
 */
import { buildSheetSceneFor, sceneToSvg } from "@permitzip/bim-kernel";
import { activeLintRules, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { createShowcaseDemoModel } from "../src/seed";

describe("Showcase G-441 round sections near the clearance", () => {
  const model = createShowcaseDemoModel("showcase-g441");

  it("reports the two return-air flex runs as a range", () => {
    const engine = new LintEngine(activeLintRules().filter((rule) => rule.id === "clash-soft"));
    engine.build(model);
    const ranges = engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => /may be too close/.test(f.message));
    expect(ranges.map((f) => [f.elementIds, f.message])).toEqual([
      [["deck-roof-east", "hvac-flex-5-flex"], "Return Air 12\"Ø return air flex may be too close: 1.928\" to 2.133\" from slab (clearance 0'-2\"; round sections measured as 12-sided)"],
      [["hvac-flex-6-flex", "slab-l2-main"], "Return Air 12\"Ø return air flex may be too close: 1.894\" to 2.098\" from slab (clearance 0'-2\"; round sections measured as 12-sided)"],
    ]);
  });

  it("distinguishes clear, unresolved and inside-clearance pairs as the required gap changes", () => {
    const engine = new LintEngine(activeLintRules().filter((rule) => rule.id === "clash-soft"));
    engine.build(model);
    const pairs = [
      ["deck-roof-east", "hvac-flex-5-flex"],
      ["hvac-flex-6-flex", "slab-l2-main"],
    ];
    const findings = (inches: number) => engine.check({
      config: { ...DEFAULT_LINT_CONFIG, structure_clearance_in: inches },
    }).filter((f) => pairs.some((pair) => pair.length === f.elementIds.length && pair.every((id) => f.elementIds.includes(id))));

    expect(findings(1.8)).toEqual([]);
    expect(findings(2).map((f) => f.message)).toEqual([
      expect.stringContaining("may be too close: 1.928"),
      expect.stringContaining("may be too close: 1.894"),
    ]);
    const inside = findings(2.2);
    expect(inside.map((f) => f.message)).toEqual([
      expect.stringContaining('is 2.133" from slab'),
      expect.stringContaining('is 2.098" from slab'),
    ]);
    expect(inside.every((f) => f.severity === "warning")).toBe(true);
  });

  it("prints the G-441 sheet with both ranges", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-g441-faceted-clearance", { projectName: "MutinyBIM Showcase" })).replace(/ /g, " ");
    expect(svg).toContain("ROUND SECTIONS NEAR THE CLEARANCE");
    expect(svg).toContain("1.928");
    expect(svg).toContain("1.894");
  });

  it("shows a separate unmeasured slope on G-442 without changing the G-441 control", () => {
    const engine = new LintEngine(activeLintRules().filter((rule) => rule.id === "clash-slab-not-checked"));
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG, level: "Level 1" })).toContainEqual(expect.objectContaining({
      rule: "clash-slab-not-checked", severity: "warning", elementIds: ["slab-g442-slope"],
    }));
    expect(model.elements["vp-g442-sloped-slab-coverage"]).toMatchObject({ kind: "viewport", sheetId: "sheet-g442-sloped-slab-coverage" });
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-g442-sloped-slab-coverage", { projectName: "MutinyBIM Showcase" }));
    expect(svg).toContain("SLOPED SLAB CHECK COVERAGE");
    expect(svg).toMatch(/clash\s+and\s+clearance\s+not\s+checked/);
  });

});
