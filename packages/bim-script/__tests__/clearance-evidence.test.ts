/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { checks, defineScript, runScript, sliceModel, units } from "../src";

it("refuses a malformed clearance evidence request before it reads anything", async () => {
  const empty: ModelState = { modelId: "clearance-evidence-options", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      expect(() => checks.clearanceEvidence(ctx, { first: "", second: "b" })).toThrow(/needs first/);
      expect(() => checks.clearanceEvidence(ctx, { first: "a" } as never)).toThrow(/needs second/);
      expect(() => checks.clearanceEvidence(ctx, { first: "a", second: "b", gap: 1 } as never)).toThrow(/gap/);
      expect(() => checks.clearanceEvidence(ctx, { first: "a", second: "b", softClearance: units.mm(-1) })).toThrow(/softClearance must/);
      expect(() => checks.clearanceEvidence(ctx, { first: "a", second: "b" })).toThrow(/no element a/);
      ctx.report("checked", true);
    },
  });
  const result = await runScript(script, { slice: sliceModel(empty, script.manifest.reads), values: {}, scriptHash: "sha256:clearance-evidence" });
  expect(result.report).toEqual([{ label: "checked", value: true }]);
});
