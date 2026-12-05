/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { kitExample } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";

test("saved Showcase receives only a shareable draft from the ordinary core script tools", async () => {
  const model = createShowcaseDemoModel("neutral-spec-live-proof");
  const example = kitExample("brand-neutral-spec");
  if (!example) throw new Error("Missing brand-neutral spec example");
  const result = await runScriptThroughCoreTools(model, example.source, { repoRoot: resolve(__dirname, "../../.."), apply: false });
  if (result.preview?.status !== "reported") throw new Error(JSON.stringify(result.preview));
  expect(result.preview).toMatchObject({ report: [{ label: "Brand-neutral specification draft", value: { family: "heat_provider",
    fields: [{ metric: "heating_output", range: { unit: "kW", minimum: 8, typical: 9, maximum: 10 } }] } }] });
  const report = JSON.stringify(result.preview.report);
  for (const secret of ["Example Private Vendor", "PRIVATE-STOCK-44", "Internal example note", "12345678", "private-order-id", "private-synthetic-offer"]) {
    expect(report).not.toContain(secret);
  }
  expect(result.preview.apply_with).toBeUndefined();
  expect(result.model).toEqual(model);
}, 120_000);
