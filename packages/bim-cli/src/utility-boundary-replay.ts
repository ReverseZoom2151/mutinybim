// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalBytes, CONTENT_DIGEST_RE, isPlaced, linkAdapterId, parseDigest, partConnector, type ModelState } from "@permitzip/bim-kernel";
import { convert, isCurrencyCode, isUnitCode, type UnitCode } from "@permitzip/bim-units";
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const digest = z.string().regex(CONTENT_DIGEST_RE);
const point = z.strictObject({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() });
const endpoint = z.strictObject({ partId: id, connectorId: id, levelId: id, pointMm: point });
const measure = z.strictObject({ value: z.number().finite().positive(), unit: z.string().min(1).max(16) });
const charge = z.strictObject({ id, boundaryDigest: digest, issuer: id, currency: z.string().length(3), minor: z.number().int().safe().nonnegative() });
const selectionSchema = z.strictObject({ schema: z.literal("utility-boundary-selection/v1"), modelId: id, boundaryDigest: digest, recordsDigest: digest,
  requiredReferences: z.array(id).max(30) });
const boundarySchema = z.strictObject({ schema: z.literal("utility-boundary-evidence/v1"), boundaryId: id, revision: id,
  locationBasis: z.enum(["proposed", "survey_reference"]), toleranceMm: z.number().finite().nonnegative().max(1000),
  utility: endpoint, customer: endpoint, feederId: id, feederSourcePort: id });
const recordsSchema = z.strictObject({ schema: z.literal("utility-connection-records/v1"),
  references: z.array(z.strictObject({ id, digest })).max(30),
  design: z.strictObject({ id, boundaryDigest: digest, capacity: measure, voltage: measure, frequency: measure }).optional(),
  estimate: charge.optional(), issuedCharge: charge.optional(),
  authority: z.strictObject({ id, issuer: id, status: z.enum(["submitted", "returned", "accepted_in_record"]), boundaryDigest: digest, designId: id,
    designDigest: digest,
    dependencies: z.array(z.strictObject({ id, digest })).max(30) }).optional() });

export class UtilityBoundaryError extends Error {}

function exactDigest(bytes: Uint8Array, pin?: string): string {
  const parsed = pin === undefined ? null : parseDigest(pin);
  if (pin !== undefined && (!parsed || !CONTENT_DIGEST_RE.test(pin))) throw new UtilityBoundaryError("Supply an exact SHA-256, SHA-384 or SHA-512 digest.");
  const alg = parsed?.alg ?? "sha512";
  return `${alg}:${createHash(alg).update(bytes).digest("hex")}`;
}

function read<T>(schema: z.ZodType<T>, bytes: Uint8Array, label: string, pin?: string): T {
  if (!bytes.byteLength || bytes.byteLength > 256 * 1024) throw new UtilityBoundaryError(`Choose a nonempty ${label} file smaller than 256 KiB.`);
  if (pin && exactDigest(bytes, pin) !== pin) throw new UtilityBoundaryError(`The ${label} file differs from the independently retained digest.`);
  try { return schema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))); }
  catch { throw new UtilityBoundaryError(`The ${label} file has an unsupported evidence shape.`); }
}

function valueIn(input: z.infer<typeof measure>, unit: UnitCode): number | null {
  if (!isUnitCode(input.unit)) return null;
  try {
    const value = convert(input.value, input.unit, unit);
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch { return null; }
}

/** Local document/native evidence only. Does not authenticate the document issuer or approve a connection. */
export function replayUtilityBoundary(model: ModelState, files: { selection: Uint8Array; boundary: Uint8Array; records: Uint8Array }, reviewed?: string) {
  const scope = read(selectionSchema, files.selection, "selection");
  if (scope.modelId !== model.modelId) throw new UtilityBoundaryError("This is not the selected native model.");
  const boundary = read(boundarySchema, files.boundary, "boundary evidence", scope.boundaryDigest);
  const docs = read(recordsSchema, files.records, "connection records", scope.recordsDigest);
  const refs = new Map(docs.references.map(({ id, digest }) => [id, digest]));
  const authorityRefs = new Map(docs.authority?.dependencies.map(({ id, digest }) => [id, digest]));
  if (new Set(scope.requiredReferences).size !== scope.requiredReferences.length || refs.size !== docs.references.length ||
      (docs.authority && authorityRefs.size !== docs.authority.dependencies.length) || boundary.utility.partId === boundary.customer.partId ||
      (docs.estimate && docs.estimate.id === docs.issuedCharge?.id)) throw new UtilityBoundaryError("Identify distinct endpoints, required references, and financial records.");

  const ids = new Set<string>([boundary.feederId]);
  const live = (id: string) => {
    const record = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
    return record?.id === id && !("deleted" in record && record.deleted === true) ? record : undefined;
  };
  function nativeEndpoint(ref: z.infer<typeof endpoint>) {
    ids.add(ref.partId); ids.add(ref.levelId);
    const part = live(ref.partId);
    const missing = { ...ref, nativePointMm: null, voltageV: null, state: "native_endpoint_not_read" };
    if (part?.kind !== "part" || !isPlaced(part)) return missing;
    ids.add(part.typeId); ids.add(part.levelId);
    if (part.host && "elementId" in part.host) ids.add(part.host.elementId);
    const type = live(part.typeId), level = live(part.levelId);
    if (type?.kind !== "part_type" || level?.kind !== "level") return missing;
    const port = partConnector(part, type, ref.connectorId);
    if (!port || port.connector.domain !== "electrical") return missing;
    const p = { ...port.position, z: port.position.z + level.elevationMm };
    if (!Object.values(p).every(Number.isFinite)) return missing;
    const matches = part.levelId === ref.levelId && Math.hypot(p.x - ref.pointMm.x, p.y - ref.pointMm.y, p.z - ref.pointMm.z) <= boundary.toleranceMm;
    const voltageV = port.connector.voltage;
    return { ...ref, nativePointMm: p, voltageV: voltageV && Number.isFinite(voltageV) && voltageV > 0 ? voltageV : null,
      state: matches ? "matches_documented_position" : "position_or_level_changed" };
  }
  const utility = nativeEndpoint(boundary.utility), customer = nativeEndpoint(boundary.customer);
  const feeder = live(boundary.feederId);
  const feederMatches = feeder?.kind === "service_link" && linkAdapterId(feeder) === "electrical" && feeder.role === "feeder" &&
    feeder.source.elementId === boundary.utility.partId && feeder.source.port === boundary.feederSourcePort && feeder.members.length === 1 &&
    feeder.members[0]?.elementId === boundary.customer.partId && feeder.members[0]?.connector === boundary.customer.connectorId;
  const nativeMatches = utility.state === "matches_documented_position" && customer.state === "matches_documented_position" && feederMatches;
  const basisDigest = exactDigest(canonicalBytes({ scope, records: [...ids].sort().map((id) => ({ id, record: live(id) ?? null })) }), reviewed);
  const standing = reviewed === undefined ? "not_replayed" : basisDigest === reviewed ? "matches_review" : "review_stale";
  const design = docs.design ? { id: docs.design.id, capacityVa: valueIn(docs.design.capacity, "VA"), voltageV: valueIn(docs.design.voltage, "V"),
    frequencyHz: valueIn(docs.design.frequency, "Hz"), currentBoundary: docs.design.boundaryDigest === scope.boundaryDigest } : null;
  const designCurrent = !!design?.currentBoundary && design.capacityVa !== null && design.frequencyHz !== null && design.voltageV !== null && customer.voltageV !== null &&
    Math.abs(design.voltageV - customer.voltageV) < 1e-6;
  const references = scope.requiredReferences.map((id) => ({ id, documentaryPin: refs.get(id) ?? null,
    quotedByAuthority: refs.has(id) && authorityRefs.get(id) === refs.get(id) }));
  const authority = docs.authority;
  const authorityMatches = authority?.boundaryDigest === scope.boundaryDigest && authority.designId === design?.id && designCurrent && docs.design &&
    exactDigest(canonicalBytes(docs.design), authority.designDigest) === authority.designDigest &&
    references.every(({ quotedByAuthority }) => quotedByAuthority) && authorityRefs.size === references.length &&
    nativeMatches && standing !== "review_stale" && boundary.locationBasis === "survey_reference";
  function money(row: z.infer<typeof charge> | undefined) {
    if (!row) return null;
    const currentBoundary = row.boundaryDigest === scope.boundaryDigest;
    return { id: row.id, issuer: row.issuer, currentBoundary,
      amount: currentBoundary && isCurrencyCode(row.currency) ? { currency: row.currency, minor: row.minor } : null };
  }
  return { schema: "utility-boundary-replay/v1", purpose: "documentary_reference_only_no_approval", standing, basisDigest,
    boundary: { id: boundary.boundaryId, revision: boundary.revision, locationBasis: boundary.locationBasis, utility, customer,
      feeder: { id: boundary.feederId, matchesNativeEnds: feederMatches === true }, nativeMatches: nativeMatches === true },
    design: design && { ...design, currentNativeVoltageBasis: designCurrent }, references,
    estimate: money(docs.estimate), utilityIssuedCharge: money(docs.issuedCharge),
    authorityEvidence: authority ? { id: authority.id, issuer: authority.issuer, citedStatus: authority.status,
      standing: authorityMatches ? "record_scope_matches" : "record_scope_unverified", issuerIdentity: "not_authenticated" } : null,
    unresolved: !authorityMatches || authority?.status !== "accepted_in_record" };
}
