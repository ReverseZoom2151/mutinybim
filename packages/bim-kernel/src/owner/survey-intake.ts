// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { convert } from "@permitzip/bim-units";
import { canonicalBytes, parseDigest, sha256HexOf } from "../authorship/canonical";
import { sourceDocumentPinSchema, type SourceDocumentPin } from "../graph/document-evidence";
import { placementOf } from "../placement/types";
import { modelToShared, siteOf } from "../site";
import type { ModelState } from "../types";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/u);
const datum = z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u);
const unit = z.enum(["m", "mm", "ft", "ftUS"]);
const coordinate = z.number().finite().min(-100_000_000).max(100_000_000);
const purpose = z.enum(["site-coordination", "owner-feasibility-review", "design-handoff"]);
const audience = z.enum(["owner", "survey-team", "design-team"]);
const role = z.enum(["survey", "engineering"]);
const basisPin = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const target = z.strictObject({ kind: z.enum(["benchmark", "part-insertion"]), id });
const intake = z.strictObject({
  format: z.literal("mutiny-owner-survey-intake-v1"),
  source: sourceDocumentPinSchema,
  supersedes: sourceDocumentPinSchema.optional(),
  purpose, audience,
  horizontal: z.strictObject({ crs: datum, datum, unit }).optional(),
  vertical: z.strictObject({ datum, unit }).optional(),
  tolerancesMm: z.strictObject({ horizontal: z.number().finite().positive().max(1_000), vertical: z.number().finite().positive().max(1_000) }),
  controls: z.array(z.strictObject({ target, easting: coordinate.optional(), northing: coordinate.optional(), elevation: coordinate.optional() })).max(64),
  ownerRecord: z.strictObject({
    state: z.enum(["consent-recorded", "declined"]), source: sourceDocumentPinSchema, purpose, audience, reference: id,
  }).optional(),
  observations: z.array(z.discriminatedUnion("state", [
    z.strictObject({ role, state: z.literal("pending") }),
    z.strictObject({ role, state: z.literal("observed"), basis: basisPin, reference: id }),
    z.strictObject({ role, state: z.literal("reviewed"), basis: basisPin, reference: id }),
  ])).max(2).optional(),
});

export type OwnerSurveyIntake = z.input<typeof intake>;
export type OwnerSurveyIntakeReview = ReturnType<typeof reviewOwnerSurveyIntake>;
type BasisStatus = "matches" | "source_unspecified" | "model_unspecified" | "does_not_match";
type AxisStanding = "matched" | "outside_tolerance" | "basis_unresolved" | "control_unavailable" | "not_provided";

const digest = (data: object) => `sha256:${sha256HexOf(canonicalBytes(data))}`;
const samePin = (a: z.output<typeof sourceDocumentPinSchema>, b: z.output<typeof sourceDocumentPinSchema>) =>
  a.id === b.id && a.revision === b.revision && a.digest === b.digest;
const ordered = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const assessment = (provided: boolean, comparable: boolean, delta: number | null, tolerance: number): AxisStanding =>
  !provided ? "not_provided" : !comparable ? "basis_unresolved" : delta === null ? "control_unavailable" : delta <= tolerance ? "matched" : "outside_tolerance";

/** Review already disclosed survey declarations against the saved site's known controls. No model or sharing change. */
export function reviewOwnerSurveyIntake(model: Pick<ModelState, "modelId" | "revision" | "elements">, input: unknown) {
  const parsed = intake.safeParse(input);
  if (!parsed.success) throw new Error(`Invalid owner survey intake at ${parsed.error.issues[0]?.path.join(".") || "intake"}.`);
  const entry = parsed.data;
  const { source, supersedes, purpose, audience, tolerancesMm, horizontal, vertical } = entry;
  if (supersedes && (supersedes.id !== source.id || supersedes.revision === source.revision)) throw new Error("A prior survey source must name an earlier separate revision of this asset.");
  const controlKey = ({ kind, id }: z.output<typeof target>) => `${kind}:${id}`;
  if (new Set(entry.controls.map((row) => controlKey(row.target))).size !== entry.controls.length) throw new Error("Name each survey control only once.");
  if (entry.observations && new Set(entry.observations.map(({ role }) => role)).size !== entry.observations.length) throw new Error("Name one current observation per review discipline.");
  if (entry.controls.some(({ easting, northing, elevation }) => (easting === undefined) !== (northing === undefined) ||
      (easting === undefined && elevation === undefined))) throw new Error("Provide both horizontal coordinates, an elevation, or both for each named control.");

  const site = siteOf(model);
  const { crs } = site;
  const horizontalStatus: BasisStatus = !horizontal ? "source_unspecified" : !crs?.crsCode || !crs.horizontalDatum || !crs.linearUnit ? "model_unspecified"
    : horizontal.crs === crs.crsCode && horizontal.datum === crs.horizontalDatum ? "matches" : "does_not_match";
  const verticalStatus: BasisStatus = !vertical ? "source_unspecified" : !crs?.verticalDatum ? "model_unspecified"
    : vertical.datum === crs.verticalDatum ? "matches" : "does_not_match";
  const controls = [...entry.controls].sort((a, b) => ordered(controlKey(a.target), controlKey(b.target)));
  const native = controls.map(({ target: locate }) => {
    if (locate.kind === "benchmark") return crs?.benchmarks?.find(({ id: key }) => key === locate.id) ?? null;
    const part = model.elements[locate.id];
    if (part?.kind !== "part" || ("deleted" in part && part.deleted === true) || part.host || part.planeId || (crs?.gridScaleFactor ?? 1) !== 1) return null;
    const placed = placementOf(part);
    if (placed.state !== "placed") return null;
    const level = model.elements[placed.levelId];
    if (level?.kind !== "level" || ("deleted" in level && level.deleted === true)) return null;
    const world = modelToShared(site, { ...placed.position, z: level.elevationMm + placed.offsetMm });
    return { id: locate.id, eastingMm: world.eastWest, northingMm: world.northSouth, elevationMm: world.elevation };
  });
  const byControl = controls.map((record, i) => {
    const ref = native[i];
    const h = horizontal && horizontalStatus === "matches" && record.easting !== undefined && record.northing !== undefined
      && ref?.eastingMm !== undefined && ref.northingMm !== undefined
      ? Math.hypot(convert(record.easting, horizontal.unit, "mm") - ref.eastingMm, convert(record.northing, horizontal.unit, "mm") - ref.northingMm) : null;
    const v = vertical && verticalStatus === "matches" && record.elevation !== undefined && ref
      ? Math.abs(convert(record.elevation, vertical.unit, "mm") - ref.elevationMm) : null;
    return { target: record.target,
      horizontal: { standing: assessment(record.easting !== undefined, horizontalStatus === "matches", h, tolerancesMm.horizontal), residualMm: h },
      vertical: { standing: assessment(record.elevation !== undefined, verticalStatus === "matches", v, tolerancesMm.vertical), residualMm: v },
    };
  });
  const reviewBasis = digest({ format: "mutiny-owner-survey-review-basis-v1", modelId: model.modelId, source, supersedes: supersedes ?? null, purpose, audience,
    horizontal: horizontal ?? null, vertical: vertical ?? null, tolerancesMm, controls, native: native.map((item) => item
      ? { id: item.id, eastingMm: item.eastingMm ?? null, northingMm: item.northingMm ?? null, elevationMm: item.elevationMm } : null),
    modelCrs: crs ? { crs: crs.crsCode ?? null, horizontalDatum: crs.horizontalDatum ?? null, verticalDatum: crs.verticalDatum ?? null, linearUnit: crs.linearUnit ?? null } : null,
  });
  const owner = entry.ownerRecord;
  const ownerStanding = !owner ? "not_recorded" : !samePin(owner.source, source) || owner.purpose !== purpose || owner.audience !== audience
    ? "not_for_this_handoff" : owner.state === "declined" ? "declined" : "declared_for_this_handoff";
  const reviewers = (["survey", "engineering"] as const).map((discipline) => {
    const record = entry.observations?.find(({ role }) => role === discipline);
    const standing = !record || record.state === "pending" ? "pending" : record.basis !== reviewBasis ? "stale" : record.state;
    return { role: discipline, standing };
  });
  const gaps: string[] = [];
  if (ownerStanding !== "declared_for_this_handoff") gaps.push("owner_consent_unresolved");
  if (horizontalStatus !== "matches") gaps.push("horizontal_basis_unresolved");
  if (verticalStatus !== "matches") gaps.push("vertical_basis_unresolved");
  for (const axis of ["horizontal", "vertical"] as const) {
    const declared = byControl.filter((_, i) => axis === "horizontal" ? controls[i]!.easting !== undefined : controls[i]!.elevation !== undefined);
    if (!declared.length || declared.some((row) => row[axis].standing !== "matched")) gaps.push(`${axis}_controls_unresolved`);
  }
  for (const reviewer of reviewers) if (reviewer.standing !== "reviewed") gaps.push(`${reviewer.role}_review_unresolved`);
  return { format: "mutiny-owner-survey-review-v1" as const, model: { id: model.modelId, revision: model.revision }, source, supersedes: supersedes ?? null,
    purpose, audience, reviewBasis, ownerStanding, reviewers, gaps,
    coordinateBasis: { horizontal: horizontalStatus, vertical: verticalStatus, sourceHorizontalUnit: horizontal?.unit ?? null, sourceVerticalUnit: vertical?.unit ?? null, modelHorizontalUnit: crs?.linearUnit ?? null },
    controls: byControl, standing: gaps.length ? "review_gaps" as const : "disclosed_review_complete" as const,
    sourceCheck: "declared_only" as const, grantsAccess: false as const,
  };
}

export interface OwnerSurveySourceStore {
  /** Existing authorized access in the saved model's project. The pin is an asset key, not a path or URL. */
  reopen(modelId: string, pin: SourceDocumentPin): Promise<Uint8Array | null>;
}

/** Reopen the authorized original without extracting its contents or changing access. Host-only. */
export async function reviewOwnerSurveyIntakeWithSource(model: Pick<ModelState, "modelId" | "revision" | "elements">, input: unknown, store: OwnerSurveySourceStore) {
  const review = reviewOwnerSurveyIntake(model, input);
  let bytes: Uint8Array | null = null;
  try { bytes = await store.reopen(model.modelId, review.source); } catch { /* Missing and denied are both unavailable. */ }
  const expected = parseDigest(review.source.digest)!; // Already admitted by the shared pinned source schema.
  let exactSource: "matched" | "source_unavailable" | "wrong_bytes" | "digest_unavailable" = "source_unavailable";
  if (bytes?.byteLength && bytes.byteLength <= 32 * 1024 * 1024) {
    try {
      const actual = expected.alg === "sha256" ? sha256HexOf(bytes) : Array.from(new Uint8Array(await globalThis.crypto.subtle.digest(
        expected.alg === "sha384" ? "SHA-384" : "SHA-512", Uint8Array.from(bytes).buffer)), (b) => b.toString(16).padStart(2, "0")).join("");
      exactSource = actual === expected.hex ? "matched" : "wrong_bytes";
    } catch { exactSource = "digest_unavailable"; }
  }
  return { review, exactSource, standing: exactSource === "matched" && review.standing === "disclosed_review_complete"
    ? "review_material_ready" as const : "review_gaps" as const, grantsAccess: false as const };
}
