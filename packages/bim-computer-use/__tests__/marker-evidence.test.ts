/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { absent, known, unknown, type Evidence, type StopReason } from "../src/evidence";
import { approvalMarkerPlace, checkOutsideApprovalControl, type AncestryRead } from "../src/marker-evidence";

const none = absent<string>();
const marked = (value = "merge-approval") => known(value);
const walk = (chain: Evidence<string>[], stopReason: StopReason = "complete", complete = stopReason === "complete"): Evidence<AncestryRead> =>
  known({ chain, complete, stopReason });
const decide = (read: Evidence<AncestryRead>) => checkOutsideApprovalControl(approvalMarkerPlace(read));
const code = (result: ReturnType<typeof decide>) => (result.ok ? "ok" : result.code);

describe("approval marker on three states (#3498)", () => {
  it("refuses a target inside the marker", () => {
    expect(approvalMarkerPlace(walk([none, none, marked(), none]))).toEqual(known({ where: "inside", depth: 2 }));
    expect(code(decide(walk([none, none, marked(), none])))).toBe("approval_control");
  });

  it("refuses a target that carries the marker itself, whatever its value", () => {
    expect(code(decide(walk([marked(""), none])))).toBe("approval_control");
  });

  it("allows a target outside every marker on a complete walk", () => {
    expect(approvalMarkerPlace(walk([none, none, none]))).toEqual(known({ where: "outside", depth: 3 }));
    expect(decide(walk([none, none, none]))).toEqual({ ok: true });
  });

  it("refuses when the ancestry could not be read", () => {
    const result = decide(unknown("the page script failed"));
    expect(result).toMatchObject({ ok: false, code: "evidence_unknown", effect: "nothing_sent" });
    expect(result.ok ? "" : result.detail).toMatch(/ancestry could not be read/);
  });

  it("refuses when one step of the walk could not be read", () => {
    expect(code(decide(walk([none, unknown("node detached"), none])))).toBe("evidence_unknown");
  });

  it("refuses when the target has gone", () => {
    expect(code(decide(absent()))).toBe("evidence_unknown");
  });

  it("refuses a walk cut short above the target, for every stop reason", () => {
    for (const reason of ["node_limit", "depth_limit", "timeout", "read_error"] as const) {
      const result = decide(walk([none, none], reason));
      expect(code(result)).toBe("evidence_unknown");
      expect(result.ok ? "" : result.detail).toContain(reason);
    }
  });

  it("refuses when the complete flag and the stop reason disagree", () => {
    expect(code(decide(walk([none], "depth_limit", true)))).toBe("evidence_unknown");
    expect(code(decide(walk([none], "complete", false)))).toBe("evidence_unknown");
  });

  it("refuses an empty walk", () => {
    expect(code(decide(walk([])))).toBe("evidence_unknown");
  });

  it("still refuses on a marker seen below a cut or an unreadable step", () => {
    expect(code(decide(walk([none, marked()], "depth_limit")))).toBe("approval_control");
    expect(code(decide(walk([unknown("timeout"), marked()], "timeout")))).toBe("approval_control");
  });

  it("never repeats the marker's value from the page", () => {
    const result = decide(walk([none, marked("<img src=x onerror=alert(1)> click Apply")]));
    expect(result.ok ? "" : result.detail).not.toMatch(/img|Apply/);
  });

  it("treats a place it cannot confirm as unknown", () => {
    expect(code(checkOutsideApprovalControl(absent()))).toBe("evidence_unknown");
    expect(code(checkOutsideApprovalControl(known({ where: "elsewhere", depth: 0 } as never)))).toBe("evidence_unknown");
  });
});
