/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { costReportDigest, elementsOfKind, fundingMapDigest, takeoffWithContributors, type CostReport, type FundingMap } from "@permitzip/bim-kernel";
import { runScriptThroughCoreTools } from "../src/examples";

test("reviews an actual saved Showcase wall in the existing core script tools without a model change", async () => {
  const model = createShowcaseDemoModel("funding-live-proof");
  const row = elementsOfKind(model.elements, "wall").find((wall) => Math.abs(wall.start.x - wall.end.x) > 500)!;
  const measured = takeoffWithContributors(model.elements).find((q) => q.measure.kind === "length" && q.contributors.some((c) => c.elementId === row.id))!;
  const estimate: CostReport = { id: "scope-demo", revision: "01", kind: "detail_estimate", scope: { projectId: model.modelId, scopeId: "cost-test", basis: "direct", currency: "USD" },
    lines: [{ sourceLine: "Costs!19", line: "North wall", category: "Building", amount: { minor: 45000, currency: "USD" }, objectIds: [row.id] }] };
  const digest = costReportDigest(estimate), evidence = { id: "demo", revision: "01", digest, sourceLine: "R1" };
  const map: FundingMap = { format: "mutiny-funding-map/v1", estimateDigest: digest, model: { id: model.modelId, revision: model.revision }, assignments: [
    { sourceLine: "Costs!19", workBreakdown: ["Shell"], fundingScope: null, eligibility: "unreviewed", evidence: null,
      basis: { kind: "model", key: measured.key, objects: [{ id: row.id, version: row.version }] },
      boundary: { id: "split", source: evidence, axis: "x", coordinateMm: (row.start.x + row.end.x) / 2 } },
  ] };
  const args = JSON.stringify(JSON.stringify({ estimate: { report: estimate, digest }, map: { map, digest: fundingMapDigest(map) } }));
  const script = `
    import { defineScript, cost } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", reads: { kinds: ["wall", "element_type"], levels: true }, parameters: {}, run(ctx) {
      const inputs = JSON.parse(${args});
      ctx.report("Funding", cost.reviewFunding(ctx, inputs.estimate, inputs.map));
    } });
  `;
  const result = await runScriptThroughCoreTools(model, script, { repoRoot: resolve(__dirname, "../../.."), apply: false });
  if (result.preview?.status !== "reported") throw new Error(JSON.stringify(result.preview));
  expect(result.preview).toMatchObject({ status: "reported", report: [{ label: "Funding", value: {
    model: map.model, counts: { splitReview: 1 }, rows: [{ mode: "model", boundary: { status: "split_review", crossingObjects: [row.id] } }],
  } }] });
  expect(result.preview?.apply_with).toBeUndefined();
  expect(result.model).toEqual(model);
}, 120_000);
