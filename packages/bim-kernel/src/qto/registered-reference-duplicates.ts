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

/** Advisory on demand. No handoff, quantity or model state changes. */
export function reviewRegisteredPdfDuplicates(model: Pick<ModelState, "modelId" | "revision" | "elements">, input: RegisteredPdfDuplicateInput) {
  const parsed = inputSchema.parse(input);
  const capture = { modelId: model.modelId, revision: model.revision };
  const notChecked = (reason: NotCheckedReason, detail: string) => {
    const body = { format: "mutiny-registered-pdf-duplicates/v1" as const, capture, status: "not_checked" as const, reason, detail };
    return { ...body, receiptId: hash({ ...body, requested: parsed }) };
  };
  const fetched = parsed.rows.map((row) => {
    const underlay = model.elements[asElementId(row.underlayId)];
    const measurement = underlay?.kind === "drawing_underlay" ? underlay.referenceMeasurements?.find((m) => m.id === row.measurementId) : undefined;
    return underlay?.kind === "drawing_underlay" && measurement ? { underlay, measurement, row } : null;
  });
  const [a, b] = fetched;
  if (!a || !b) return notChecked("missing", "Read both selected measurement records and their saved PDF placements.");
  if (a.underlay.id === b.underlay.id) return notChecked("unsupported", "Use the same-page review for measurements on one saved placement.");
  if ([a, b].some(({ measurement }) => measurement.crossPageArea) || a.measurement.kind !== b.measurement.kind) {
    return notChecked("unsupported", "Compare two current, single-page measurements of the same kind. Composite areas are not checked here.");
  }
  for (const { underlay, measurement, row } of [a, b]) {
    if (!isPinnedPdfPage(underlay)) return notChecked("unsupported", "Use full-file PDF pins, not preview hashes or unpinned layouts.");
    if (!underlay.calibration || canonicalJson(underlay.calibration) !== canonicalJson(measurement.calibration) ||
      measurement.pageSize.x !== row.observedPageSize.x || measurement.pageSize.y !== row.observedPageSize.y ||
      referenceMeasurementStatus(underlay, measurement, row.observedDigest) === "stale") {
      return notChecked("stale", "A source file, page extent, retained measurement or saved placement changed.");
    }
    if (referenceMeasurementStatus(underlay, measurement, row.observedDigest) !== "accepted") {
      return notChecked("not_accepted", "Choose two current, accepted single-page measurements.");
    }
  }
  const registered = checkReferenceRegistration([a, b].map(({ underlay, measurement }) => ({ underlayId: underlay.id, levelId: underlay.levelId,
    calibration: measurement.calibration, pageSize: measurement.pageSize })), parsed.registration);
  if (typeof registered === "string") return notChecked("registration_failed", registered);
  if (model.elements[registered.levelId]?.kind !== "level") return notChecked("registration_failed", "Read the common saved model level.");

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
