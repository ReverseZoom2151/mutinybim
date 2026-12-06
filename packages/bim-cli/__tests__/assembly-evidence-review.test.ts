/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

const id = asElementId;
const encode = (value: string) => new TextEncoder().encode(value);
const sha = (bytes: Uint8Array, alg: string) => `${alg}:${createHash(alg).update(bytes).digest("hex")}`;
const native: ModelState = {
  modelId: "synthetic-fit", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [],
  elements: {
    wall: { id: id("wall"), version: 1, authoredRev: {}, kind: "wall", wallType: "test-wall-a", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 },
      thickness: 120, height: 2800, values: { "material.layer_set": "layer-a", "arch.fire_rating_hr": 1 } },
    opening: { id: id("opening"), version: 1, authoredRev: {}, kind: "opening", openingType: "door", mark: "A1", hostId: id("wall"),
      offset: 1000, width: 900, height: 2000, position: { x: 1000, y: 0 }, typeId: id("opening-type") },
    "opening-type": { id: id("opening-type"), version: 1, authoredRev: {}, kind: "element_type", name: "Synthetic installed opening", forKinds: ["opening"] },
  },
};
const layer = [{ materialId: "board-p", thicknessMm: 10, function: "finish" }, { materialId: "core-p", thicknessMm: 110, function: "structure" }];
const alternate = [layer[0]!, { ...layer[1]!, materialId: "core-q" }];
const row = { id: "A1", role: "opening", wallId: "wall", openingId: "opening", requirementId: "R01", listingId: "L01" };
const installedDetail = { wrap: "wrap-test-a", joint: "joint-test-a" };
const requirement = { schema: "assembly-requirements/v1", rows: [{ id: "R01", performance: { kind: "resistance", criteria: "test-criteria", minutes: 60 } }] };
const tested = { id: "L01", role: "opening", coverage: "whole_assembly", performance: { kind: "resistance", criteria: "test-criteria", minutes: 60 },
  wallType: "test-wall-a", wallThicknessMm: 120, wallLayers: layer, opening: { typeId: "opening-type", openingType: "door", minWidthMm: 750, maxWidthMm: 900, minHeightMm: 1900, maxHeightMm: 2000 },
  requiredDetails: installedDetail };
const listing = { schema: "assembly-tested-listings/v1", rows: [tested] };
const installation = { schema: "assembly-documented-installation/v1", layerSets: [{ id: "layer-a", layers: layer }, { id: "layer-b", layers: alternate }],
  rows: [{ id: "A1", wallId: "wall", openingId: "opening", details: installedDetail }] };

async function review(model = native, change: { requirement?: unknown; listing?: unknown; installation?: unknown; pin?: string; receipt?: string } = {}) {
  let out = "", err = "";
  const reads: string[] = [];
  const requirements = encode(JSON.stringify(change.requirement ?? requirement)), listings = encode(JSON.stringify(change.listing ?? listing));
  const installed = encode(JSON.stringify(change.installation ?? installation));
  const selection = encode(JSON.stringify({ schema: "assembly-evidence-selection/v1", modelId: native.modelId, rows: [row],
    requirementsDigest: sha(requirements, "sha256"), listingsDigest: change.pin ?? sha(listings, "sha384"), installationDigest: sha(installed, "sha512") }));
  const files = new Map([["saved.json", encode(modelFileText(model))], ["scope.json", selection], ["requirements.json", requirements],
    ["listing.json", listings], ["installation.json", installed]]);
  const code = await runMutiny(["assembly-evidence-review", "saved.json", "--selection", "scope.json", "--requirements", "requirements.json",
    "--listings", "listing.json", "--installation", "installation.json", ...(change.receipt ? ["--receipt", change.receipt] : []), "--json"], {
    repoRoot: ".", readFile: async () => { throw new Error("Unscoped file read"); },
    readFileIfExists: async (name) => { reads.push(name); return files.get(name) ?? null; },
    writeFile: async () => { throw new Error("Do not edit source or model files"); }, stdout: (s) => { out += s; }, stderr: (s) => { err += s; },
  });
  return { code, report: out ? JSON.parse(out) : null, err, reads };
}

it("keeps the complete documentation match tied to its exact native type, ordered build-up and source bytes", async () => {
  installFirstPartyAddOns();
  const exact = await review();
  expect(exact).toMatchObject({ code: 0, report: { purpose: "documented_evidence_only", standing: "not_replayed",
    rows: [{ installedLayerSetId: "layer-a", state: "documented_basis_matches_for_review", issues: [] }] } });
  expect(exact.report.basisDigest).toMatch(/^sha512:[a-f0-9]{128}$/);
  expect(exact.reads).toEqual(["saved.json", "scope.json", "requirements.json", "listing.json", "installation.json"]);
  expect(await review(native, { receipt: exact.report.basisDigest })).toMatchObject({ code: 0, report: { standing: "matches_review" } });
  const changed = withUpgradePolicy(() => true, () => executeCommand(native, { type: "set_element_values", elementIds: ["wall"], values: { "material.layer_set": "layer-b" } }));
  if (!changed.ok) throw new Error(changed.error.message);
  expect(changed.model.elements.wall).toMatchObject({ thickness: 120, values: { "arch.fire_rating_hr": 1, "material.layer_set": "layer-b" } });
  expect(await review(changed.model, { receipt: exact.report.basisDigest })).toMatchObject({ code: 1, report: { standing: "review_stale", rows: [
    { state: "unverified", issues: ["ordered_wall_layer_substitution", "retained_native_or_document_basis_changed"] },
  ] } });
  const changedListing = { ...listing, rows: [{ ...tested, coverage: "product_only" }] };
  expect(await review(native, { listing: changedListing, pin: exact.report.sourceDigests.listings })).toMatchObject({ code: 1, report: null, err: "The exact tested listing bytes differ from the retained pin." });
});

it("does not equate product evidence, another fire measure, or an incompatible listed installation with applicability", async () => {
  const product = await review(native, { listing: { ...listing, rows: [{ ...tested, coverage: "product_only",
    performance: { kind: "reaction_to_fire", system: "synthetic-system", classification: "synthetic-A" }, opening: { ...tested.opening, maxWidthMm: 800 } }] },
  installation: { ...installation, rows: [{ ...installation.rows[0]!, details: { joint: "joint-test-a" } }] } });
  expect(product).toMatchObject({ code: 1, report: { rows: [{ state: "unverified", issues: ["listing_does_not_cover_assembly", "different_performance_kind",
    "opening_type_or_size_not_covered", "installation_detail_not_matched:wrap"] }] } });
  const opening = native.elements.opening;
  if (opening?.kind !== "opening") throw new Error("Missing synthetic opening");
  const wrongHost = { ...native, elements: { ...native.elements, opening: { ...opening, hostId: id("different-wall") } } };
  expect(await review(wrongHost)).toMatchObject({ code: 1, report: { rows: [{ state: "unverified", issues: ["wrong_native_opening_host"] }] } });
  const tooSmall = { ...native, elements: { ...native.elements, opening: { ...opening, width: 700 } } };
  expect(await review(tooSmall)).toMatchObject({ code: 1, report: { rows: [{ state: "unverified", issues: ["opening_type_or_size_not_covered"] }] } });
});
