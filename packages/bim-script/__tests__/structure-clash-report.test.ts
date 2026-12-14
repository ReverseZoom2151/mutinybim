/**
 * @jest-environment node
 *
 * Idea #80, structure-first clash tests, as a script sees them: a 4 m wall
 * 3 m high, and a 200 × 300 mm beam with its top at 2.8 m crossing it.
 * `checks.clashReport({ types: ["structure"] })` flags the beam while the
 * wall has no opening for it, is clear once it has one, and always says
 * which structure-first pairs it tested, so "no clash" never reads as
 * "not tested". Without "structure" nothing changes. The Showcase's S-301
 * note states the result for its own frame, and the last test keeps it true.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, OPENING_SILL_KEY, buildSheetSceneFor, executeCommand, sceneToSvg, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { evaluateClashReport } from "../src";

function build(commands: readonly Command[]): ModelState {
  let model: ModelState = { modelId: "structure-clash", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  withUpgradePolicy(() => true, () => {
    for (const command of commands) {
      const result = executeCommand(model, command);
      if (!result.ok) throw new Error(result.error.message);
      model = { ...result.model, revision: (model.revision + 1) as Revision };
    }
  });
  return model;
}

const BASE: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } },
  { type: "create_element", elementId: "b", kind: "beam", levelId: "L1", baseOffsetMm: 2800, size: { widthMm: 200, depthMm: 300 }, placement: { kind: "line", start: { x: 2000, y: -1000 }, end: { x: 2000, y: 1000 } }, values: { mark: "B-1" } },
];

const OPENING: Command = { type: "create_hosted", elementId: "bo", kind: "opening", openingType: "opening", mark: "BO-1", hostId: "w", s: 2000, side: 1, size: { widthMm: 300, heightMm: 450 }, values: { [OPENING_SILL_KEY]: 2400 } };

describe("checks.clashReport structure-first pairs (#80)", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("flags a beam through a wall with no opening and says what it tested", () => {
    const report = evaluateClashReport(build(BASE), { types: ["structure"] });
    expect(report.by_rule).toEqual({ "clash-structure": 1 });
    expect(report.findings).toEqual([expect.objectContaining({ rule: "clash-structure", severity: "error", elements: expect.arrayContaining(["b", "w"]) })]);
    expect(report.structure).toEqual([
      { between: "beams and walls", status: "clashes", count: 1 },
      { between: "columns and walls", status: "not tested", count: 0 },
      { between: "structure and structure", status: "not tested", count: 0 },
    ]);
  });

  it("counts column intersections separately and never reports a skipped or empty scope as clear", () => {
    const model = build([...BASE,
      { type: "create_element", elementId: "c", kind: "column", levelId: "L1", size: { widthMm: 180, depthMm: 180, heightMm: 3000 }, placement: { kind: "point", position: { x: 2000, y: 0 } } },
    ]);
    const report = evaluateClashReport(model, { types: ["structure"], maxFindings: 1 });
    expect(report.structure?.map((row) => row.count)).toEqual([1, 1, 1]);
    expect(report.findings).toHaveLength(1);
    expect(evaluateClashReport(model, { types: ["structure"], ids: ["c"] }).structure?.map((row) => row.count)).toEqual([0, 1, 1]);
    for (const options of [{ skipRules: ["clash-structure"] }, { scope: "touched" as const }, { level: "Other" }]) {
      const result = evaluateClashReport(model, { types: ["structure"], ...options });
      expect(result.structure?.map((row) => row.status)).toEqual(["not tested", "not tested", "not tested"]);
    }
  });

  it("is clear once the wall has an opening the beam fits through", () => {
    const report = evaluateClashReport(build([...BASE, OPENING]), { types: ["structure"], detail: "summary" });
    expect(report.total).toBe(0);
    expect(report.structure?.[0]).toEqual({ between: "beams and walls", status: "clear", count: 0 });
  });

  it("is opt-in: other clash types and the default report neither run it nor add the pairs", () => {
    const model = build(BASE);
    for (const options of [{}, { types: ["hard", "soft", "junctions"] as const }, { ruleset: "default" as const }]) {
      const report = evaluateClashReport(model, options);
      expect(report.by_rule["clash-structure"]).toBeUndefined();
      expect(report).not.toHaveProperty("structure");
    }
  });

  it("Showcase: S-301 says what the structure-first check found, and the check agrees", () => {
    const model = createShowcaseDemoModel();
    const report = evaluateClashReport(model, { types: ["structure"], detail: "summary" });
    expect(report.total).toBe(81);
    expect(report.structure).toEqual([
      { between: "beams and walls", status: "clear", count: 0 },
      { between: "columns and walls", status: "clashes", count: 81 },
      { between: "structure and structure", status: "clear", count: 0 },
    ]);
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-s301" as never, { projectName: "MutinyBIM Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("STRUCTURE-FIRST CLASH CHECK (OPT-IN)");
    expect(svg).toContain("BEAMS THROUGH WALLS: TESTED, CLEAR.");
    expect(svg).toContain("81 COLUMN AND WALL OVERLAPS");
    expect(svg).toContain("BEAMS AND COLUMNS AGAINST EACH OTHER: CLEAR.");
  });
});
