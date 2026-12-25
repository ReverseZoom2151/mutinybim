/** @jest-environment node */
import { RISK_REPORT_LEVEL, RISK_REPORT_PLAN, RISK_REPORT_QUESTIONS, RISK_REPORT_ROOMS, RISK_REPORT_SHADING, RISK_REPORT_SHEET } from "@permitzip/bim-first-party/seed";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { evaluateClashes, evaluateRiskReport } from "../src";
import { openQuestionsOf } from "../src/risk-report";

const showcase = withShowcaseFixture();

it("G-940 hatches each room as the risk report counts it, and lists the same buckets (#2282)", () => {
  const model = showcase();
  const ducts = Object.keys(model.elements).filter((id) => id.startsWith("g940-") && model.elements[id]?.kind === "run_segment");
  expect(ducts).toHaveLength(6);
  const clashes = evaluateClashes(model, { ids: ducts, involving: true, types: ["hard"] });
  const ours = new Set<string>(Object.values(RISK_REPORT_QUESTIONS));
  const r = evaluateRiskReport(model, [{ source: "clashes", findings: clashes }], openQuestionsOf(model).filter((q) => ours.has(q.id)), { levels: [RISK_REPORT_LEVEL] });
  expect(r.totals).toEqual({ clashes: 3, "questions:open": 2 });
  expect(r.buckets.map((b) => [b.roomId ?? b.key, b.counts.clashes, b.counts["questions:open"], b.density?.total ?? null])).toEqual([
    [RISK_REPORT_ROOMS.plant, 2, 1, RISK_REPORT_SHADING[RISK_REPORT_ROOMS.plant].density],
    ["level:L2", 1, 0, null],
    [RISK_REPORT_ROOMS.store, 0, 1, RISK_REPORT_SHADING[RISK_REPORT_ROOMS.store].density],
  ]);

  // The hatches on the plan: crosshatch for the densest, none for the office.
  const fills = Object.values(model.elements).filter((el) => el.kind === "drawing_item" && "ownerId" in el && el.ownerId === RISK_REPORT_PLAN && "shape" in el && el.shape === "region");
  expect(fills.map((f) => ("fill" in f ? (f.fill as { pattern?: string }).pattern : undefined)).sort()).toEqual(["crosshatch", "dots"]);
  const sheet = model.elements[RISK_REPORT_SHEET];
  expect(sheet && "number" in sheet ? sheet.number : undefined).toBe("G-940");
}, 600_000);
