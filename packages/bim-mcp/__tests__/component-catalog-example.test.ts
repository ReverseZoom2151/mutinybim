/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { kitExample } from "@permitzip/bim-script";
import { runScriptThroughCoreTools } from "../src/examples";

test("keeps component conditions and provenance in a read-only report through saved Showcase core tools", async () => {
  const demo = createShowcaseDemoModel("catalog-live-proof");
  const example = kitExample("component-ratings");
  if (!example) throw new Error("Missing ratings example");
  const run = await runScriptThroughCoreTools(demo, example.source, { repoRoot: resolve(__dirname, "../../.."), apply: false });
  if (run.preview?.status !== "reported") throw new Error(JSON.stringify(run.preview));
  expect(run.preview).toMatchObject({ report: [{ label: "Component measured conditions", value: { fields: [
    { metric: "heating_output", status: "comparable", range: { typical: 9, unit: "kW" } },
    { metric: "real_power_input", status: "other_basis_only", range: null },
  ] } }] });
  expect(run.preview.apply_with).toBeUndefined();
  expect(run.model).toEqual(demo);
}, 120_000);
