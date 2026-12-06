/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { elementsOfKind } from "@permitzip/bim-kernel";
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

test("binds two independent private offers to every exact saved native placement through core tools", async () => {
  const model = createShowcaseDemoModel("native-substitution-proof");
  const parts = elementsOfKind(model.elements, "part").filter((part) => !part.planned);
  const target = parts.find((part) => parts.filter((other) => other.typeId === part.typeId).length >= 2)!;
  const type = model.elements[target.typeId]!;
  const placements = parts.filter((part) => part.typeId === type.id).map(({ id, version }) => ({ id, version }));
  expect(placements.length).toBeGreaterThanOrEqual(2);
  const kinds = [...new Set(Object.values(model.elements).map((element) => element.kind))];
  const base = kitExample("brand-neutral-spec")!.source;
  const script = base.replace('reads: {}', `reads: { kinds: ${JSON.stringify(kinds)}, levels: true }`)
    .replace('// The internal mapping review is deliberately not reported in this public draft.', `
    const required = documents.brandNeutralSpecification(offerPin, catalogPin, mapPin);
    const audience = { kind: "project_internal", projectId: "example-project", teamId: "review-team" };
    const scope = {
      format: "mutiny-supplier-substitution/v1", audience, model: ${JSON.stringify({ id: model.modelId, revision: model.revision })},
      type: ${JSON.stringify({ id: type.id, version: type.version })}, placements: ${JSON.stringify(placements)},
      baselineSpecDigest: required.contentDigest,
    };
    const retained = { scope, digest: documents.supplierSubstitutionScopeDigest(scope) };
    const baseline = { offer: offerPin, catalog: catalogPin, mapping: mapPin };
    const candidateFor = (alt) => {
      const doc = { id: "another-sensitive-document", revision: "23", digest: "sha256:" + "3".repeat(64) };
      const source = { ...doc, sourceLine: "Other#13" };
      const altCatalog = { ...catalog, id: "another-private-catalog", variants: [{ ...catalog.variants[0], id: "unrelated-variant",
        ratings: [{ ...catalog.variants[0].ratings[0], id: "unrelated-claim", source,
          range: { unit: "W", minimum: 8000, typical: 9000, maximum: alt },
        }],
      }] };
      const nextCatalogPin = { catalog: altCatalog, digest: documents.componentCatalogDigest(altCatalog) };
      const altOffer = { ...offer, document: doc, catalogDigest: nextCatalogPin.digest, variantId: "unrelated-variant",
        privateFields: { ...offer.privateFields, vendor: "Different Private Vendor", sku: "ANOTHER-SECRET-SKU" } };
      const nextOfferPin = { offer: altOffer, digest: documents.privateComponentOfferDigest(altOffer) };
      const altMapping = { ...mapping, offerDigest: nextOfferPin.digest,
        confirmations: [{ ...mapping.confirmations[0], claimId: "unrelated-claim", claimedSource: source }] };
      return { offer: nextOfferPin, catalog: nextCatalogPin, mapping: { mapping: altMapping, digest: documents.brandNeutralMappingDigest(altMapping) } };
    };
    const same = candidateFor(10000);
    const publicSame = documents.brandNeutralSpecification(same.offer, same.catalog, same.mapping);
    if (JSON.stringify(required) !== JSON.stringify(publicSame)) throw new Error("Public bytes changed with an equivalent supplier.");
    ctx.report("Internal supplier comparison", documents.reviewSupplierSubstitution(ctx, baseline, same, retained));
    ctx.report("Different rated bound", documents.reviewSupplierSubstitution(ctx, baseline, candidateFor(11000), retained).standing);
    ctx.report("Unconfirmed required bound", documents.reviewSupplierSubstitution(ctx, baseline, candidateFor(null), retained).standing);
    const missing = { ...scope, placements: scope.placements.slice(1) };
    let refused = false;
    try {
      documents.reviewSupplierSubstitution(ctx, baseline, same, { scope: missing, digest: documents.supplierSubstitutionScopeDigest(missing) });
    } catch (error) {
      refused = String(error).includes("every exact placed instance");
    }
    if (!refused) throw new Error("A reduced count was accepted.");
    const changedAudience = { ...scope, audience: { ...scope.audience, teamId: "unreviewed-team" } };
    refused = false;
    try {
      documents.reviewSupplierSubstitution(ctx, baseline, same, { ...retained, scope: changedAudience });
    } catch (error) {
      refused = String(error).includes("retained pin");
    }
    if (!refused) throw new Error("The review accepted a changed audience without a new pin.");
    const restarted = { ...scope, model: { ...scope.model, revision: scope.model.revision + 1 } };
    refused = false;
    try {
      documents.reviewSupplierSubstitution(ctx, baseline, same, { scope: restarted, digest: documents.supplierSubstitutionScopeDigest(restarted) });
    } catch (error) {
      refused = String(error).includes("exact saved model revision");
    }
    if (!refused) throw new Error("The review accepted a scope from a different saved revision.");
    const wrongVersion = { ...scope, type: { ...scope.type, version: scope.type.version + 1 } };
    refused = false;
    try {
      documents.reviewSupplierSubstitution(ctx, baseline, same, { scope: wrongVersion, digest: documents.supplierSubstitutionScopeDigest(wrongVersion) });
    } catch (error) {
      refused = String(error).includes("exact saved native part type");
    }
    if (!refused) throw new Error("The review accepted a different version of the native type.");
    `);
  const options = { repoRoot: resolve(__dirname, "../../.."), apply: false };
  const partial = await runScriptThroughCoreTools(model, script.replace(`kinds: ${JSON.stringify(kinds)}`, 'kinds: ["part"]'), options);
  expect(JSON.stringify(partial.preview)).toContain("Include all model kinds");
  const result = await runScriptThroughCoreTools(model, script, options);
  if (result.preview?.status !== "reported") throw new Error(JSON.stringify(result.preview));
  expect(result.preview.report).toMatchObject([
    { label: "Internal supplier comparison", value: { standing: "same_reviewed_ratings",
      count: { value: placements.length, unit: "each", contributors: placements.map(({ id }) => id).sort() },
      audience: { kind: "project_internal", projectId: "example-project", teamId: "review-team" } } },
    { label: "Different rated bound", value: "different_ratings" },
    { label: "Unconfirmed required bound", value: "unresolved" },
    { label: "Brand-neutral specification draft" },
  ]);
  const report = JSON.stringify(result.preview.report);
  for (const secret of ["Different Private Vendor", "ANOTHER-SECRET-SKU", "another-sensitive-document", "unrelated-claim", "Other#13"]) {
    expect(report).not.toContain(secret);
  }
  expect(result.preview.apply_with).toBeUndefined();
  expect(result.model).toEqual(model);
}, 120_000);
