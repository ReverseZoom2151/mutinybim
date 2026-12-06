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
  } }, { label: "Internal submittal revision comparison", value: { private: true,
    pageChanges: expect.arrayContaining([expect.objectContaining({ id: "bill", status: "changed" })]),
    equipmentChanges: [{ itemKey: "unit", clearedIssues: ["variant_mismatch", "quantity_mismatch"], newIssues: [] }],
    applicability: [{ status: "reported_conditions_match", native: [{ elementId: "rtu-1", matches: true }],
      evidence: { range: { typical: 450, unit: "mm" } } }],
  } }] });
  expect(result.preview.apply_with).toBeUndefined();
  expect(result.model).toEqual(model);
}, 120_000);

test("will not promote an expired package, wrong rating conditions, or unobserved datasheet", async () => {
  const model = createShowcaseDemoModel("supplier-live-controls");
  const example = kitExample("supplier-submittal")!;
  const replacement = `
    const compare = (scoped, requestedDate, next = current) => documents.compareSupplierSubmittalRevisions(ctx, previous, next,
      { scope: scoped, digest: documents.submittalApplicabilityScopeDigest(scoped) }, requestedDate);
    const wrongConditions = { ...scope, checks: [{ ...scope.checks[0], conditions: { ...conditions, mode: "delivery" } }] };
    const wrongLocator = { ...scope, checks: [{ ...scope.checks[0], anchor: { ...scope.checks[0].anchor, sourceLine: "Unseen#7" } }] };
    const stale = compare(scope, "2027-02-02");
    const wrong = compare(wrongConditions, "2027-01-15");
    const unattributed = compare(wrongLocator, "2027-01-15");
    const unobserved = compare(scope, "2027-01-15", { ...current, observed: current.observed.filter(({ slot }) => slot !== "small-data") });
    ctx.report("Applicability controls", [stale, wrong, unattributed, unobserved].map((row) => row.applicability[0].status));
    let refused = false;
    try {
      documents.compareSupplierSubmittalRevisions(ctx, previous, current,
        { scope: wrongLocator, digest: documents.submittalApplicabilityScopeDigest(scope) }, "2027-01-15");
    } catch (error) {
      refused = String(error).includes("retained applicability scope");
    }
    if (!refused) throw new Error("The authored visual locator could be edited against the old pin.");
  `;
  const source = example.source.replace(/    ctx.report\("Internal submittal revision comparison"[\s\S]*?"2027-01-15"\)\);/u, replacement);
  expect(source).not.toBe(example.source);
  const result = await runScriptThroughCoreTools(model, source, { repoRoot: resolve(__dirname, "../../.."), apply: false });
  if (result.preview?.status !== "reported") throw new Error(JSON.stringify(result.preview));
  expect(result.preview).toMatchObject({ report: [expect.anything(), { label: "Applicability controls",
    value: ["period_unconfirmed", "rating_unresolved", "rating_unresolved", "selection_unresolved"] }] });
  expect(result.model).toEqual(model);
}, 120_000);
