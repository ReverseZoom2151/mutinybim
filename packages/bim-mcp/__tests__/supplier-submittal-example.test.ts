/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { kitExample } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";

test("verifies the previously saved Showcase part and type without selecting a quote or applying edits", async () => {
  const model = createShowcaseDemoModel("supplier-live-proof");
  const example = kitExample("supplier-submittal");
  if (!example) throw new Error("Missing supplier review example");
  const result = await runScriptThroughCoreTools(model, example.source, { repoRoot: resolve(__dirname, "../../.."), apply: false });
  if (result.preview?.status !== "reported") throw new Error(JSON.stringify(result.preview));
  expect(result.preview).toMatchObject({ report: [{ label: "Internal supplier submittal", value: { private: true, model: { id: model.modelId, revision: model.revision },
    equipment: [{ selectedModel: [{ matches: true, elementId: "rtu-1" }], chosenVariant: null, issues: ["variant_mismatch", "quantity_mismatch"] }],
    views: expect.arrayContaining([expect.objectContaining({ slotIds: ["small-data", "small-copy"] })]),
    claimedCertifications: [{ certificationVerified: false, pageMatched: true }],
  } }] });
  expect(result.preview.apply_with).toBeUndefined();
  expect(result.model).toEqual(model);
}, 120_000);
