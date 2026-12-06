/** @jest-environment node */
import { createShowcaseDemoModel } from "../src/seed/showcase";
import {
  executeCommand,
  findImpactedSheets,
  withUpgradePolicy,
  type Command,
} from "@permitzip/bim-kernel";

describe("findImpactedSheets", () => {
  it("identifies the exact data-center sheets impacted by CRAH-1 / CRAH-1S edits without civil/roof false positives", () => {
    const before = createShowcaseDemoModel("impact-test");
    const edits: readonly Command[] = [
      { type: "set_parameters", id: "dc-crah-1", scope: "instance", values: { serves: "Data Hall 01 (2N study)" } } as Command,
      {
        type: "place_part",
        partId: "dc-crah-2n-opt",
        typeId: "showcase:dc-crah-unit@1",
        levelId: "L1",
        discipline: "mechanical",
        position: { x: Math.round(146 * 304.8), y: Math.round(69 * 304.8) },
        offsetMm: 0,
        rotationDeg: 0,
        mark: "CRAH-1S",
        values: { serves: "Data Hall 01 (2N redundant study)", chw_loop: "Secondary CHW" },
      } as Command,
    ];
    const after = withUpgradePolicy(() => true, () => {
      let cur = before;
      for (const cmd of edits) {
        const res = executeCommand(cur, cmd);
        if (!res.ok) throw new Error(res.error.message);
        cur = res.model;
      }
      return cur;
    });

    const impacted = findImpactedSheets(before, after);
    const numbers = impacted.map((s) => s.number);
    expect(numbers).toContain("M-152");
    expect(numbers).toContain("A-151");
    expect(numbers).not.toContain("C-100");
    expect(numbers).not.toContain("S-151");

    const m152 = impacted.find((s) => s.number === "M-152");
    expect(m152).toBeDefined();
    expect(m152?.highlights.length).toBeGreaterThanOrEqual(2);
    expect(m152?.highlights.map((h) => h.status)).toEqual(expect.arrayContaining(["modified", "added"]));
  });
});
