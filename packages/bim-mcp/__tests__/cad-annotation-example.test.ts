/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { asRevision, DEFAULT_SETTINGS, intakeDrawing } from "@permitzip/bim-kernel";
import { runScriptThroughCoreTools } from "../src/examples";

it("reports exact CAD annotation coverage through the existing script kit, without changing the model", async () => {
  const originalText = [0, "SECTION", 2, "ENTITIES", 0, "TEXT", 1, "Verify in person", 0, "ACAD_TABLE", 5, "12", 67, 1, 410, "A02",
    0, "ENDSEC", 0, "EOF", ""].join("\r\n");
  const receipt = await intakeDrawing({
    source: { key: "arch/A02", revision: "01", name: "Synthetic drawing", discipline: "architecture", format: "dxf", status: "current" },
    bytes: new TextEncoder().encode(originalText),
  }, { async savePinnedDrawing() {} });
  const payload = JSON.stringify(JSON.stringify({ receipt, originalText }));
  const script = `
    import { defineScript, documents } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
      const { receipt, originalText } = JSON.parse(${payload});
      const report = documents.reviewCadAnnotations(receipt, originalText);
      ctx.report("CAD inventory", { counts: report.counts, entries: report.entries });
    } });
  `;
  const model = { modelId: "cad-inventory-proof", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  const result = await runScriptThroughCoreTools(model, script, { repoRoot: resolve(__dirname, "../../.."), apply: false });
  expect(result.preview).toMatchObject({
    status: "reported",
    report: [{ label: "CAD inventory", value: { counts: { text: 1, table: 1 }, entries: [
      { dxfKind: "TEXT", rawText: "Verify in person" },
      { dxfKind: "ACAD_TABLE", disposition: "manual-review", rawText: null, layout: "A02" },
    ] } }],
  });
  expect(result.preview?.apply_with).toBeUndefined();
  expect(result.model).toEqual(model);
}, 120_000);
