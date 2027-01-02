/**
 * @jest-environment node
 *
 * #5286 slice 1 on Showcase A-1260: the plan read scored against the plan's answer key with the kernel's
 * scorePlanRead. Every wall read matches its key wall. Only the placed walls leave out the one-line wall over 104,
 * which the score lists as missing. The table sits on the sheet without overlapping the plan or the report.
 */
import { sheetProof } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { PLAN_READ_ANSWER_KEY, showcasePlanReadScores } from "../src/seed/showcase-plan-read";

describe("Showcase A-1260 plan read score", () => {
  it("scores every wall read 1.0 and the placed walls with the one-line wall missing", () => {
    const { read, placed } = showcasePlanReadScores();
    expect(PLAN_READ_ANSWER_KEY.walls).toHaveLength(12);
    expect(read.alignment).toEqual({ method: "none", offsetMm: { x: 0, y: 0 } });
    expect(read.walls).toMatchObject({ keyCount: 12, readCount: 12, matched: 12, precision: 1, recall: 1, f1: 1, maxEndpointErrorMm: 0, missing: [], extra: [] });
    expect(placed.walls).toMatchObject({ keyCount: 12, readCount: 11, matched: 11, precision: 1, recall: 0.9167, missing: ["N-104"], extra: [] });
    expect(read.doors).toMatchObject({ keyCount: 0, readCount: 0, f1: null });
  });

  it("puts the score table on A-1260 clear of the plan and the report", () => {
    const model = createShowcaseDemoModel("showcase-a1260-score");
    const view = model.elements["view-a1260-plan-read-score"];
    if (view?.kind !== "view" || !view.props?.scheduleV2 || view.props.scheduleV2.source.kind !== "static") throw new Error("score table missing");
    expect(view.props.scheduleV2.source.rows).toEqual([
      { what: "Walls read", counts: "12 of 12 key, 12 read", precision: "1.00", recall: "1.00", f1: "1.00", error: "0.0 mm", missing: "none" },
      { what: "Walls placed", counts: "11 of 12 key, 11 read", precision: "1.00", recall: "0.92", f1: "0.96", error: "0.0 mm", missing: "N-104" },
    ]);
    expect(model.elements["vp-a1260-plan-read-score"]).toBeDefined();
    const proof = sheetProof(model, "sheet-a1260-plan-read", { projectName: "MutinyBIM Showcase" });
    expect(proof.findings).toEqual([]);
  });
});
