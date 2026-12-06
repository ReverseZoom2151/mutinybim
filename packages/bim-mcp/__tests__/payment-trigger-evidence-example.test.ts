/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { kitExample } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";

test("runs the payment evidence example through ordinary core tools on unchanged saved Showcase", async () => {
  const model = createShowcaseDemoModel("payment-evidence-live-proof");
  const example = kitExample("payment-trigger-evidence");
  if (!example) throw new Error("Missing payment evidence example");
  const result = await runScriptThroughCoreTools(model, example.source, { repoRoot: resolve(__dirname, "../../.."), apply: false });
  if (result.preview?.status !== "reported") throw new Error(JSON.stringify(result.preview));
  expect(result.preview).toMatchObject({ report: [{ label: "Contract milestone evidence", value: { rows: [{
    id: "delivery", status: "accepted_evidence_recorded", percentBasisPoints: 2500,
    invoiceCreated: false, milestoneMarkedComplete: false, payableDetermined: false,
  }] } }] });
  expect(result.preview.apply_with).toBeUndefined();
  expect(result.model).toEqual(model);
}, 120_000);
