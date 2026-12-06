// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalBytes, CONTENT_DIGEST_RE, layerSetOf, parseDigest, type ModelState } from "@permitzip/bim-kernel";
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const mm = z.number().finite().nonnegative().max(100_000);
const digest = z.string().regex(CONTENT_DIGEST_RE);
const role = z.enum(["wall", "opening"]);
const layer = z.strictObject({ materialId: id, thicknessMm: mm, function: id.optional() });
const performance = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("resistance"), criteria: id, minutes: z.number().finite().positive().max(600) }),
  z.strictObject({ kind: z.literal("reaction_to_fire"), system: id, classification: id }),
]);
const detail = z.record(id, id).refine((value) => Object.keys(value).length <= 16);
const selectionSchema = z.strictObject({ schema: z.literal("assembly-evidence-selection/v1"), modelId: id,
  requirementsDigest: digest, listingsDigest: digest, installationDigest: digest,
  rows: z.array(z.strictObject({ id, role, wallId: id, openingId: id.optional(), requirementId: id, listingId: id })).min(1).max(24) });
const requirementsSchema = z.strictObject({ schema: z.literal("assembly-requirements/v1"),
  rows: z.array(z.strictObject({ id, performance })).max(100) });
const listingsSchema = z.strictObject({ schema: z.literal("assembly-tested-listings/v1"), rows: z.array(z.strictObject({
  id, role, coverage: z.enum(["whole_assembly", "product_only"]), performance, wallType: id, wallThicknessMm: mm,
  wallLayers: z.array(layer).min(1).max(24),
  opening: z.strictObject({ typeId: id, openingType: id, minWidthMm: mm, maxWidthMm: mm, minHeightMm: mm, maxHeightMm: mm })
    .refine((value) => value.minWidthMm > 0 && value.minHeightMm > 0 && value.maxWidthMm >= value.minWidthMm && value.maxHeightMm >= value.minHeightMm).optional(),
  requiredDetails: detail,
})).max(100) });
const installationSchema = z.strictObject({ schema: z.literal("assembly-documented-installation/v1"),
  layerSets: z.array(z.strictObject({ id, layers: z.array(layer).min(1).max(24) })).max(100),
  rows: z.array(z.strictObject({ id, wallId: id, openingId: id.optional(), details: detail })).max(100),
});

export class AssemblyEvidenceError extends Error {}

function read<T>(schema: z.ZodType<T>, bytes: Uint8Array, description: string, pin?: string): T {
  if (!bytes.byteLength || bytes.byteLength > 1024 * 1024) throw new AssemblyEvidenceError(`Choose a nonempty ${description} file smaller than 1 MiB.`);
  if (pin && hash(bytes, pin) !== pin) throw new AssemblyEvidenceError(`The exact ${description} bytes differ from the retained pin.`);
  try { return schema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))); }
  catch { throw new AssemblyEvidenceError(`The ${description} file has an unsupported evidence shape.`); }
}

function hash(bytes: Uint8Array, pin?: string): string {
  const parsed = pin === undefined ? null : parseDigest(pin);
  if (pin !== undefined && (!parsed || !CONTENT_DIGEST_RE.test(pin))) throw new AssemblyEvidenceError("Use an exact SHA-256, SHA-384 or SHA-512 review pin.");
  const alg = parsed?.alg ?? "sha512";
  return `${alg}:${createHash(alg).update(bytes).digest("hex")}`;
}

function byId<T extends { readonly id: string }>(rows: readonly T[], label: string) {
  const map = new Map(rows.map((row) => [row.id, row]));
  if (map.size !== rows.length) throw new AssemblyEvidenceError(`Use distinct ${label} IDs.`);
  return map;
}

type Performance = z.infer<typeof performance>;
function performanceProblem(required: Performance, declared: Performance): string | null {
  if (required.kind !== declared.kind) return "different_performance_kind";
  if (required.kind === "resistance" && declared.kind === "resistance") {
    if (required.criteria !== declared.criteria) return "different_resistance_criteria";
    if (declared.minutes < required.minutes) return "shorter_declared_resistance";
  }
  if (required.kind === "reaction_to_fire" && declared.kind === "reaction_to_fire" &&
      (required.system !== declared.system || required.classification !== declared.classification)) return "different_reaction_classification";
  return null;
}

/** Review documented applicability for explicit native elements. Never evaluates building regulations or certifies an installation. */
export function inspectAssemblyEvidence(model: ModelState, files: { selection: Uint8Array; requirements: Uint8Array; listings: Uint8Array; installation: Uint8Array }, reviewed?: string) {
  const scope = read(selectionSchema, files.selection, "selection");
  if (scope.modelId !== model.modelId) throw new AssemblyEvidenceError("This is not the selected native model.");
  const requirements = byId(read(requirementsSchema, files.requirements, "requirements", scope.requirementsDigest).rows, "requirement");
  const listings = byId(read(listingsSchema, files.listings, "tested listing", scope.listingsDigest).rows, "tested listing");
  const installed = read(installationSchema, files.installation, "documented installation", scope.installationDigest);
  const catalogue = byId(installed.layerSets, "installed layer set"), details = byId(installed.rows, "installation row");
  const selections = byId(scope.rows, "selection row");
  const get = (id: string) => {
    const record = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
    return record?.id === id && !("deleted" in record && record.deleted === true) ? record : undefined;
  };
  const ids = new Set<string>();
  const rows = [...selections.values()].map(({ id, role, wallId, openingId, requirementId, listingId }) => {
    const wall = get(wallId), opening = openingId === undefined ? undefined : get(openingId);
    const requirement = requirements.get(requirementId), listing = listings.get(listingId), installation = details.get(id);
    ids.add(wallId);
    if (openingId !== undefined) ids.add(openingId);
    if (wall?.kind === "wall" && wall.typeId) ids.add(wall.typeId);
    if (opening?.kind === "opening" && opening.typeId) ids.add(opening.typeId);
    const layers = wall?.kind === "wall" ? layerSetOf(model.elements, wall, catalogue) : null;
    const issues: string[] = [];
    if (wall?.kind !== "wall") issues.push("wall_not_read");
    if (wall?.kind === "wall" && wall.typeId && get(wall.typeId)?.kind !== "element_type") issues.push("wall_type_not_read");
    if (role === "opening" && (opening?.kind !== "opening" || opening.hostId !== wallId)) issues.push("wrong_native_opening_host");
    if (role === "wall" && openingId !== undefined) issues.push("opening_is_outside_wall_only_scope");
    if (!requirement) issues.push("requirement_not_read");
    if (!listing) issues.push("listing_not_read");
    if (!installation || installation.wallId !== wallId || installation.openingId !== openingId) issues.push("installation_scope_not_read");
    if (!layers) issues.push("installed_wall_layers_not_read");
    if (listing) {
      if (listing.coverage !== "whole_assembly" || listing.role !== role) issues.push("listing_does_not_cover_assembly");
      if (requirement) {
        const problem = performanceProblem(requirement.performance, listing.performance);
        if (problem) issues.push(problem);
      }
      if (wall?.kind === "wall" && (listing.wallType !== wall.wallType || listing.wallThicknessMm !== wall.thickness)) issues.push("wall_type_or_thickness_substitution");
      if (layers && hash(canonicalBytes(layers.layers)) !== hash(canonicalBytes(listing.wallLayers))) issues.push("ordered_wall_layer_substitution");
      if (role === "opening" && (!listing.opening || opening?.kind !== "opening" || !opening.typeId || get(opening.typeId)?.kind !== "element_type" ||
        listing.opening.typeId !== opening.typeId || listing.opening.openingType !== opening.openingType ||
        !Number.isFinite(opening.width) || !Number.isFinite(opening.height) ||
        opening.width < listing.opening.minWidthMm || opening.height < listing.opening.minHeightMm ||
        opening.width > listing.opening.maxWidthMm || opening.height > listing.opening.maxHeightMm)) issues.push("opening_type_or_size_not_covered");
      for (const [name, value] of Object.entries(listing.requiredDetails)) {
        if (!installation || !Object.hasOwn(installation.details, name) || installation.details[name] !== value) issues.push(`installation_detail_not_matched:${name}`);
      }
    }
    return { id, role, wallId, openingId: openingId ?? null, requirementId, listingId, installedLayerSetId: layers?.id ?? null,
      requirement: requirement?.performance ?? null, declaration: listing?.performance ?? null, issues,
      state: issues.length ? "unverified" : "documented_basis_matches_for_review" };
  });
  const records = [...ids].sort().map((id) => ({ id, record: get(id) ?? null }));
  const basisDigest = hash(canonicalBytes({ scope, records }), reviewed);
  const standing = reviewed === undefined ? "not_replayed" : basisDigest === reviewed ? "matches_review" : "review_stale";
  if (standing === "review_stale") for (const row of rows) {
    row.state = "unverified";
    row.issues.push("retained_native_or_document_basis_changed");
  }
  return { schema: "assembly-evidence-review/v1", purpose: "documented_evidence_only", standing, basisDigest, rows,
    sourceDigests: { requirements: scope.requirementsDigest, listings: scope.listingsDigest, installation: scope.installationDigest } };
}
