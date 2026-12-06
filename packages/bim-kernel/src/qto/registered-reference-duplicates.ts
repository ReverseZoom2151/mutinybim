// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { measure } from "@permitzip/bim-units";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import { unionOfRegisteredAreas } from "../spaces/reference-area-union";
import { checkReferenceRegistration, crossPageSection, isPinnedPdfPage, measureReferencePoints, referenceMeasurementStatus } from "../spaces/reference-measurement";
import { sourceToModel } from "../spaces/space-geometry";
import { asElementId, type ModelState, type Vec2 } from "../types";

const point = z.strictObject({ x: z.number().finite(), y: z.number().finite() });
const pin = z.strictObject({ underlayId: z.string().min(1).max(160), measurementId: z.string().min(1).max(160),
  observedDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u), observedPageSize: point });
const inputSchema = z.strictObject({
  rows: z.tuple([pin, pin]),
  registration: z.strictObject({
    modelAnchors: z.tuple([point, point]), toleranceMm: z.number().min(0).max(25),
    pages: z.tuple([
      z.strictObject({ underlayId: z.string().min(1).max(160), points: z.tuple([point, point]) }),
      z.strictObject({ underlayId: z.string().min(1).max(160), points: z.tuple([point, point]) }),
    ]),
  }),
});
export type RegisteredPdfDuplicateInput = z.input<typeof inputSchema>;
type NotCheckedReason = "missing" | "stale" | "not_accepted" | "unsupported" | "registration_failed" | "geometry_unchecked";
const hash = (value: object) => payloadDigest(canonicalBytes(value));

// Allow only floating point noise in the common model frame. The user-supplied
// registration tolerance is not a license to merge nearby traces.
const LINE_ROUNDOFF_MM = 0.000001;
function sharedLineSpan(left: readonly Vec2[], right: readonly Vec2[]): boolean {
  for (let i = 1; i < left.length; i++) {
    const a = left[i - 1]!, b = left[i]!;
    const span = Math.hypot(b.x - a.x, b.y - a.y);
    if (span <= LINE_ROUNDOFF_MM) continue;
    const dx = (b.x - a.x) / span, dy = (b.y - a.y) / span;
    const along = (p: Vec2) => (p.x - a.x) * dx + (p.y - a.y) * dy;
    const across = (p: Vec2) => (p.x - a.x) * dy - (p.y - a.y) * dx;
    for (let j = 1; j < right.length; j++) {
      const c = right[j - 1]!, d = right[j]!;
      if (Math.abs(across(c)) > LINE_ROUNDOFF_MM || Math.abs(across(d)) > LINE_ROUNDOFF_MM) continue;
      const otherSpan = Math.hypot(d.x - c.x, d.y - c.y);
      if (otherSpan <= LINE_ROUNDOFF_MM) continue;
      const ex = (d.x - c.x) / otherSpan, ey = (d.y - c.y) / otherSpan;
      const acrossOther = (p: Vec2) => (p.x - c.x) * ey - (p.y - c.y) * ex;
      if (Math.abs(acrossOther(a)) > LINE_ROUNDOFF_MM || Math.abs(acrossOther(b)) > LINE_ROUNDOFF_MM) continue;
      const t = along(c), u = along(d);
      if (Math.min(span, Math.max(t, u)) - Math.max(0, Math.min(t, u)) > LINE_ROUNDOFF_MM) return true;
    }
  }
  return false;
}

type DuplicateModel = Pick<ModelState, "modelId" | "revision" | "elements">;

function inspectPair(model: DuplicateModel, parsed: RegisteredPdfDuplicateInput, allowMixed: boolean) {
  const fail = (reason: NotCheckedReason, detail: string) => ({ ok: false as const, reason, detail });
  const fetched = parsed.rows.map((row) => {
    const underlay = model.elements[asElementId(row.underlayId)];
    const measurement = underlay?.kind === "drawing_underlay" ? underlay.referenceMeasurements?.find((m) => m.id === row.measurementId) : undefined;
    return underlay?.kind === "drawing_underlay" && measurement ? { underlay, measurement, row } : null;
  });
  const [a, b] = fetched;
  if (!a || !b) return fail("missing", "Read both selected measurement records and their saved PDF placements.");
  if (a.underlay.id === b.underlay.id) return fail("unsupported", "Use the same-page review for measurements on one saved placement.");
  if ([a, b].some(({ measurement }) => measurement.crossPageArea) || (!allowMixed && a.measurement.kind !== b.measurement.kind)) {
    return fail("unsupported", "Compare two current, single-page measurements of the same kind. Composite areas are not checked here.");
  }
  for (const { underlay, measurement, row } of [a, b]) {
    if (!isPinnedPdfPage(underlay)) return fail("unsupported", "Use full-file PDF pins, not preview hashes or unpinned layouts.");
    if (!underlay.calibration || canonicalJson(underlay.calibration) !== canonicalJson(measurement.calibration) ||
      measurement.pageSize.x !== row.observedPageSize.x || measurement.pageSize.y !== row.observedPageSize.y ||
      referenceMeasurementStatus(underlay, measurement, row.observedDigest) === "stale") {
      return fail("stale", "A source file, page extent, retained measurement or saved placement changed.");
    }
    if (referenceMeasurementStatus(underlay, measurement, row.observedDigest) !== "accepted") {
      return fail("not_accepted", "Choose two current, accepted single-page measurements.");
    }
  }
  const registered = checkReferenceRegistration([a, b].map(({ underlay, measurement }) => ({ underlayId: underlay.id, levelId: underlay.levelId,
    calibration: measurement.calibration, pageSize: measurement.pageSize })), parsed.registration);
  if (typeof registered === "string") return fail("registration_failed", registered);
  if (model.elements[registered.levelId]?.kind !== "level") return fail("registration_failed", "Read the common saved model level.");

  return { ok: true as const, a, b, registered };
}

/** Advisory on demand. No handoff, quantity or model state changes. */
export function reviewRegisteredPdfDuplicates(model: DuplicateModel, input: RegisteredPdfDuplicateInput) {
  const parsed = inputSchema.parse(input);
  const capture = { modelId: model.modelId, revision: model.revision };
  const notChecked = (reason: NotCheckedReason, detail: string) => {
    const body = { format: "mutiny-registered-pdf-duplicates/v1" as const, capture, status: "not_checked" as const, reason, detail };
    return { ...body, receiptId: hash({ ...body, requested: parsed }) };
  };
  const selected = inspectPair(model, parsed, false);
  if (!selected.ok) return notChecked(selected.reason, selected.detail);
  const { a, b, registered } = selected;

  const toFrame = (row: typeof a) => {
    const { calibration } = row.measurement, origin = a.measurement.calibration.modelOrigin;
    const recentered = { ...calibration, modelOrigin: { x: calibration.modelOrigin.x - origin.x, y: calibration.modelOrigin.y - origin.y } };
    return (p: Vec2) => sourceToModel(recentered, p);
  };
  let evidence: "registered_shared_pick" | "registered_overlapping_area" | "registered_shared_line_span" | null = null;
  if (a.measurement.kind === "count" || a.measurement.kind === "length") {
    const kind = a.measurement.kind;
    for (const { measurement } of [a, b]) {
      const m = measureReferencePoints(kind, measurement.points, measurement.pageSize, measurement.calibration.mmPerUnit);
      if (typeof m === "string" || measurement.quantity.kind !== kind || m.value !== measurement.quantity.value) {
        return notChecked("geometry_unchecked", "The retained measurement does not match its saved points.");
      }
    }
    const left = a.measurement.points.map(toFrame(a)), right = b.measurement.points.map(toFrame(b));
    if ([...left, ...right].some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y) || Math.max(Math.abs(x), Math.abs(y)) > 1e9)) {
      return notChecked("geometry_unchecked", "The registered points are outside the supported numeric range.");
    }
    if (kind === "length") {
      if (sharedLineSpan(left, right)) evidence = "registered_shared_line_span";
    } else {
      // Floating point coincidence only. The supplied control tolerance does not merge nearby picks.
      if (left.some((p) => right.some((q) => Math.hypot(p.x - q.x, p.y - q.y) <= 0.001))) evidence = "registered_shared_pick";
    }
  } else {
    const sections = [a, b].map((r) => {
      const section = crossPageSection(r.underlay, r.measurement);
      if (typeof section === "string") return null;
      const transform = toFrame(r);
      return section.regions.map(({ points, deductions }) => ({ points: points.map(transform), deductions: deductions.map((d) => d.points.map(transform)) }));
    });
    const [left, right] = sections;
    if (!left || !right) return notChecked("geometry_unchecked", "A retained area does not match its source outline.");
    const aNet = unionOfRegisteredAreas(left), bNet = unionOfRegisteredAreas(right), both = unionOfRegisteredAreas([...left, ...right]);
    if (!aNet || !bNet || !both) return notChecked("geometry_unchecked", "The registered filled outlines exceed the supported geometry.");
    const overlap = aNet.net + bNet.net - both.net;
    const precision = Math.max(1e-5, (aNet.net + bNet.net) * 1e-12);
    if (overlap < -precision || (overlap > 0 && overlap <= precision)) {
      return notChecked("geometry_unchecked", "The putative overlap is within numerical uncertainty.");
    }
    if (overlap > precision) evidence = "registered_overlapping_area";
  }
  const x = a.measurement.source, y = b.measurement.source;
  const relation = x.sourceDigest === y.sourceDigest ? (x.page === y.page ? "same_page_bytes" : "different_pages")
    : x.provider === y.provider && x.ref === y.ref ? "different_revisions" : "different_sources";
  const sources = [a, b].map(({ underlay, measurement }) => ({ underlayId: underlay.id, measurementId: measurement.id,
    label: measurement.label, source: measurement.source, pageSize: measurement.pageSize }));
  const body = { format: "mutiny-registered-pdf-duplicates/v1" as const, capture, status: evidence ? "possible_duplicate" as const : "no_shared_geometry" as const,
    evidence, relation, sources, levelId: registered.levelId, worstControlResidual: measure("length", registered.worstResidual, "mm"),
    limits: ["Only this pair and its declared registration were checked. A geometric match is advisory, not a scope decision.",
      "No amounts, quantities, original file pins or measurement statuses are changed."] };
  return { ...body, receiptId: hash({ ...body, requested: parsed }) };
}
export type RegisteredPdfDuplicateReview = ReturnType<typeof reviewRegisteredPdfDuplicates>;

const dispositionSchema = z.strictObject({
  scopeIds: z.tuple([z.string().trim().min(1).max(120), z.string().trim().min(1).max(120)]),
  outcome: z.enum(["same_scope", "different_scopes", "needs_review"]),
  reason: z.string().trim().min(1).max(400),
});
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const observationsSchema = z.tuple([
  z.strictObject({ underlayId: z.string().min(1).max(160), digest, pageSize: point }),
  z.strictObject({ underlayId: z.string().min(1).max(160), digest, pageSize: point }),
]);
const decisionSchema = z.strictObject({
  format: z.literal("mutiny-registered-pdf-duplicate-decision/v1"),
  modelId: z.string().min(1).max(160),
  reviewedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  input: inputSchema,
  disposition: dispositionSchema,
  basisDigest: digest,
  geometry: z.enum(["possible_duplicate", "no_shared_geometry", "different_quantity_kinds"]),
  receiptId: digest,
});

export type RegisteredPdfDuplicateDisposition = z.input<typeof dispositionSchema>;
export type RegisteredPdfDuplicateObservations = z.input<typeof observationsSchema>;
export type RegisteredPdfDuplicateDecision = z.infer<typeof decisionSchema>;
export type RegisteredPdfDuplicateDecisionResult = { readonly kind: "withheld"; readonly reason: string } |
  { readonly kind: "recorded"; readonly decision: RegisteredPdfDuplicateDecision };
const withhold = (reason: string): RegisteredPdfDuplicateDecisionResult => ({ kind: "withheld", reason });

/** Seal one explicit scope decision, without changing either accepted measurement or its totals. */
export function prepareRegisteredPdfDuplicateDecision(
  model: DuplicateModel, rawInput: RegisteredPdfDuplicateInput, rawDisposition: RegisteredPdfDuplicateDisposition,
): RegisteredPdfDuplicateDecisionResult {
  const checkedInput = inputSchema.safeParse(rawInput), choice = dispositionSchema.safeParse(rawDisposition);
  if (!checkedInput.success || !choice.success) return withhold("Supply two exact source observations, controls, item scope IDs and a reason.");
  const input = checkedInput.data, disposition = choice.data;
  const pair = inspectPair(model, input, true);
  if (!pair.ok) return withhold(pair.detail);
  const { a, b, registered } = pair;
  // Never use a matching name, quantity, or XY point to choose the scope.
  const sameId = disposition.scopeIds[0] === disposition.scopeIds[1];
  if ((disposition.outcome === "same_scope" && !sameId) || (disposition.outcome === "different_scopes" && sameId)) {
    return withhold("The declared item scope IDs do not agree with the selected decision.");
  }
  let geometry: RegisteredPdfDuplicateDecision["geometry"];
  if (a.measurement.kind === b.measurement.kind) {
    const review = reviewRegisteredPdfDuplicates(model, input);
    if (review.status === "not_checked") return withhold(review.detail);
    geometry = review.status;
  } else {
    // Unequal quantity kinds cannot be compared. Check each authored quantity
    // independently before permitting a separate-scope or unresolved receipt.
    for (const { underlay, measurement } of [a, b]) {
      if (measurement.kind === "area") {
        if (typeof crossPageSection(underlay, measurement) === "string")
          return withhold("A retained area does not match its saved outline.");
      } else {
        const measured = measureReferencePoints(measurement.kind, measurement.points, measurement.pageSize, measurement.calibration.mmPerUnit);
        if (typeof measured === "string" || measured.kind !== measurement.quantity.kind || measured.value !== measurement.quantity.value)
          return withhold("A retained measurement does not match its saved points.");
      }
    }
    geometry = "different_quantity_kinds";
  }
  if (disposition.outcome === "same_scope" && geometry !== "possible_duplicate") {
    return withhold("A same-scope decision requires current shared geometry and comparable quantity kinds.");
  }
  const level = model.elements[registered.levelId];
  if (level?.kind !== "level") return withhold("Read the common saved model level.");
  const basisDigest = hash({ input, levelId: level.id, elevationMm: level.elevationMm,
    rows: [a, b].map(({ underlay, measurement }) => ({
      underlayId: underlay.id, source: underlay.source, levelId: underlay.levelId, measurement,
    })) });
  const body = { format: "mutiny-registered-pdf-duplicate-decision/v1" as const, modelId: model.modelId,
    reviewedRevision: model.revision, input, disposition, basisDigest, geometry };
  return { kind: "recorded", decision: { ...body, receiptId: hash(body) } };
}

/** Decode the bounded receipt before requesting any host reads. The checksum is not an approval or a signature. */
export function readRegisteredPdfDuplicateDecision(value: unknown): RegisteredPdfDuplicateDecision | undefined {
  const parsed = decisionSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const { receiptId, ...body } = parsed.data;
  return hash(body) === receiptId ? parsed.data : undefined;
}

/** Re-evaluate only against authorized current model data and newly reopened PDF observations. */
export function reopenRegisteredPdfDuplicateDecision(
  model: DuplicateModel, value: unknown, rawObservations: RegisteredPdfDuplicateObservations,
): RegisteredPdfDuplicateDecisionResult {
  const receipt = readRegisteredPdfDuplicateDecision(value), obs = observationsSchema.safeParse(rawObservations);
  if (!receipt || !obs.success) return withhold("The receipt or fresh PDF observations could not be verified.");
  if (receipt.modelId !== model.modelId || model.revision < receipt.reviewedRevision)
    return withhold("The decision belongs to a different saved model or a newer revision.");
  for (const [i, row] of receipt.input.rows.entries()) {
    const observed = obs.data[i];
    if (!observed || observed.underlayId !== row.underlayId || observed.digest !== row.observedDigest ||
      observed.pageSize.x !== row.observedPageSize.x || observed.pageSize.y !== row.observedPageSize.y)
      return withhold("A PDF source or exact page extent changed after review.");
  }
  const fresh = prepareRegisteredPdfDuplicateDecision(model, receipt.input, receipt.disposition);
  if (fresh.kind !== "recorded") return fresh;
  return fresh.decision.basisDigest === receipt.basisDigest && fresh.decision.geometry === receipt.geometry
    ? { kind: "recorded", decision: receipt }
    : withhold("The saved measurement, level, or checked controls changed after review.");
}
