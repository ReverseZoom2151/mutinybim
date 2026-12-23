/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { cost, defineScript, runScript, sliceModel, units } from "../src";
import example from "../examples/quantity-allowance";

const FEATURES = [...serverProtocol().features];
const empty: ModelState = { modelId: "allowance-kit", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: ReturnType<typeof defineScript>) {
  const out = await runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], FEATURES), values: {}, scriptHash: `sha256:${"d".repeat(64)}` });
  return out;
}

describe("cost.areaAllowance", () => {
  it("plans 10 % waste and full 2.88 m² boxes on a wall's net face area, as the example says", async () => {
    const out = await run(example);
    if (out.kind !== "edits") throw new Error(`expected edits: ${JSON.stringify(out)}`);
    const report = out.report?.[0]?.value as Record<string, number>;
    expect(report.wallGrossM2).toBeCloseTo(15);
    expect(report.wallNetM2).toBeCloseTo(13);
    expect(report.rowNetM2).toBeCloseTo(13);
    expect(report.wasteM2).toBeCloseTo(1.3);
    expect(report.requiredM2).toBeCloseTo(14.3);
    expect(report.boxes).toBe(5);
    expect(report.orderM2).toBeCloseTo(14.4);
  });

  it("refuses a waste that is not a ratio and a row key no pair has", async () => {
    const bad = (spec: Parameters<typeof cost.areaAllowance>[1]) => defineScript({
      kind: "layout", reads: { levels: true, kinds: ["wall", "opening"] }, parameters: {},
      run(ctx) { cost.areaAllowance(ctx, spec); },
    });
    await expect(run(bad({ waste: units.mm(10) }))).rejects.toThrow("waste as a ratio");
    await expect(run(bad({ waste: units.of("ratio", 10, "%"), rows: ["nope"] }))).rejects.toThrow("nope");
  });
});
