/** @jest-environment node */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const run = process.env.CIV7_PERF === "1" ? describe : describe.skip;
const absolute = process.env.MUTINYBIM_PERF_BUDGETS !== "relative";
const small = process.env.CIV7_PERF_TIER === "XS";

run("civ7-perf: deterministic native site", () => {
  it("measures terrain overlap and cross-discipline utility work without relaxing existing gates", () => {
    const side = small ? 24 : 60;
    const runs = small ? 300 : 900;
    const report = JSON.parse(execFileSync(process.execPath, ["--import", "tsx", resolve(__dirname, "fixtures/site-work-runner.ts"),
      small ? "XS" : "250k"], { cwd: resolve(__dirname, "../../.."), encoding: "utf8", timeout: 30_000 }));
    console.log(JSON.stringify({ ...report, absolute }));
    expect(report.facesPerSurface).toBe(2 * side ** 2);
    expect(report.utilityRuns).toBe(runs);
    expect(report.crossings).toBe((runs / 3) * 2);
    expect(report.sourceRole).toBe("proposed");
    expect(report.fillM3).toBeCloseTo((side * 10) ** 2 * 0.25, 4);
    expect(report.cutM3).toBeCloseTo(0, 6);
    expect(report.peakProcessRssMiB).toBeGreaterThan(0);
    expect(report.peakProcessRssMiB).toBeLessThan(512);
    if (absolute) {
      expect(report.overlayMs).toBeLessThan(900);
      expect(report.utilityMs).toBeLessThan(700);
    }
  });
});
