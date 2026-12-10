// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import { documentEvidenceOf } from "../graph/document-evidence";
import type { InputRef } from "../graph/types";
import { unionOfRegisteredAreas } from "../spaces/reference-area-union";
import { measureReferencePoints, referenceMeasurementStatus } from "../spaces/reference-measurement";
import { sourceToModel } from "../spaces/space-geometry";
import { asElementId, type ModelState, type Vec2 } from "../types";

const point = z.strictObject({ x: z.number().finite(), y: z.number().finite() });
const id = z.string().trim().min(1).max(160);
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const pairSchema = z.strictObject({
  rows: z.tuple([rowSchemaShape(), rowSchemaShape()]),
  modelAnchors: z.tuple([point, point]),
  toleranceMm: z.number().finite().min(0).max(25),
});
function rowSchemaShape() {
  return z.strictObject({
    underlayId: id, measurementId: id, observedDigest: digest, observedPageSize: point,
    pageAnchors: z.tuple([point, point]),
  });
}
const choiceSchema = z.strictObject({
  basisDigest: digest,
  scopeIds: z.tuple([id, id]),
  candidateReason: z.enum(["equivalent_shift", "distinct_overlap", "spelling_variant", "other"]),
  disposition: z.enum(["same_scope", "different_scopes", "unresolved"]),
  reason: z.string().trim().min(1).max(400),
  decidedBy: z.string().trim().min(1).max(120),
});
export type PdfCandidatePair = z.input<typeof pairSchema>;
export type PdfCandidateChoice = z.input<typeof choiceSchema>;
const hash = (value: object) => payloadDigest(canonicalBytes(value));
const distance = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const onPage = (p: Vec2, size: Vec2) => p.x >= 0 && p.y >= 0 && p.x <= size.x && p.y <= size.y;
type CandidateModel = Pick<ModelState, "modelId" | "elements">;
type Evidence = "equivalent_geometry" | "overlap" | "no_shared_geometry" | "incomparable";
const EPS = 1e-6;

function equivalent(kind: "count" | "length" | "area", a: readonly Vec2[], b: readonly Vec2[]): boolean {
  if (a.length !== b.length) return false;
  const near = (x: Vec2, y: Vec2) => distance(x, y) <= EPS;
  if (kind === "count") return a.every((x) => b.some((y) => near(x, y))) && b.every((y) => a.some((x) => near(x, y)));
  if (kind === "length") return a.every((x, i) => near(x, b[i]!)) || a.every((x, i) => near(x, b[b.length - i - 1]!));
  return b.some((y, offset) => near(a[0]!, y) &&
    ([1, -1].some((direction) => a.every((x, i) => near(x, b[(offset + direction * i + b.length) % b.length]!)))));
}

function overlaps(kind: "count" | "length" | "area", a: readonly Vec2[], b: readonly Vec2[]): boolean | null {
  if (kind === "count") return a.some((x) => b.some((y) => distance(x, y) <= EPS));
  if (kind === "area") {
    const regions = [a, b].map((points) => ({ points, deductions: [] }));
    const first = unionOfRegisteredAreas([regions[0]!]), second = unionOfRegisteredAreas([regions[1]!]), both = unionOfRegisteredAreas(regions);
    if (!first || !second || !both) return null;
    return first.net + second.net - both.net > Math.max(1e-5, (first.net + second.net) * 1e-12);
  }
  for (let i = 1; i < a.length; i++) {
    const p = a[i - 1]!, q = a[i]!, span = distance(p, q);
    if (span <= EPS) continue;
    const dx = (q.x - p.x) / span, dy = (q.y - p.y) / span;
    const along = (x: Vec2) => (x.x - p.x) * dx + (x.y - p.y) * dy;
    const across = (x: Vec2) => (x.x - p.x) * dy - (x.y - p.y) * dx;
    for (let j = 1; j < b.length; j++) {
      const r = b[j - 1]!, s = b[j]!, length = distance(r, s);
      if (length <= EPS || Math.abs(across(r)) > EPS || Math.abs(across(s)) > EPS) continue;
      const acrossB = (x: Vec2) => ((x.x - r.x) * (s.y - r.y) - (x.y - r.y) * (s.x - r.x)) / length;
      if (Math.abs(acrossB(p)) > EPS || Math.abs(acrossB(q)) > EPS) continue;
      const x = along(r), y = along(s);
      if (Math.min(span, Math.max(x, y)) - Math.max(0, Math.min(x, y)) > EPS) return true;
    }
  }
  return false;
}

const withheld = (reason: string) => ({ status: "withheld" as const, reason });
const PREFIX = "quantity.pdf_candidate.";

export function inspectPdfCandidatePair(model: CandidateModel, raw: PdfCandidatePair) {
  const parsed = pairSchema.safeParse(raw);
  if (!parsed.success) return withheld("Supply two exact observations, paired control points and a tolerance from 0 to 25 mm.");
  const { rows, modelAnchors, toleranceMm } = parsed.data;
  if (rows[0].underlayId === rows[1].underlayId) return withheld("Select two distinct saved PDF placements.");
  const span = distance(...modelAnchors);
  if (!Number.isFinite(span) || span <= Math.max(1, toleranceMm * 4)) return withheld("Pick well-separated shared controls.");
  const selected = rows.map((row) => {
    const underlay = model.elements[asElementId(row.underlayId)];
    if (underlay?.kind !== "drawing_underlay" || !underlay.calibration || underlay.calibration.method !== "two_points" ||
        (underlay.placement && (underlay.placement.kind !== "level" || underlay.placement.levelId !== underlay.levelId ||
          (underlay.placement.elevationOffsetMm ?? 0) !== 0))) return undefined;
    const m = underlay.referenceMeasurements?.find((item) => item.id === row.measurementId);
    if (!m || referenceMeasurementStatus(underlay, m, row.observedDigest) !== "accepted" ||
        canonicalJson(underlay.calibration) !== canonicalJson(m.calibration) ||
        canonicalJson(row.observedPageSize) !== canonicalJson(m.pageSize)) return undefined;
    const measured = measureReferencePoints(m.kind, m.points, m.pageSize, m.calibration.mmPerUnit);
    if (typeof measured === "string" || canonicalJson(measured) !== canonicalJson(m.quantity)) return undefined;
    const controls = row.pageAnchors.map((p, i) => onPage(p, m.pageSize)
      ? distance(sourceToModel(m.calibration, p), modelAnchors[i]!) : Infinity);
    if (controls.some((d) => !Number.isFinite(d) || d > toleranceMm)) return undefined;
    const points = m.points.map((p) => sourceToModel(m.calibration, p));
    if (points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return undefined;
    return { underlayId: underlay.id, levelId: underlay.levelId, row: m, points };
  });
  const a = selected[0], b = selected[1];
  if (!a || !b || a.levelId !== b.levelId) return withheld("Both accepted, measured PDF rows must match current original observations and controls on one saved level.");
  const level = model.elements[a.levelId];
  if (level?.kind !== "level") return withheld("Read the common saved model level.");
  let evidence: Evidence = "incomparable";
  if (a.row.kind === b.row.kind) {
    if (equivalent(a.row.kind, a.points, b.points)) {
      evidence = "equivalent_geometry";
    } else {
      const overlap = overlaps(a.row.kind, a.points, b.points);
      if (overlap === null) return withheld("The registered outlines exceed the supported overlap geometry.");
      evidence = overlap ? "overlap" : "no_shared_geometry";
    }
  }
  const sources = [a, b].map(({ underlayId, row }) => ({
    underlayId, measurementId: row.id, label: row.label, kind: row.kind, quantity: row.quantity,
    source: { ref: row.source.ref, page: row.source.page, sourceDigest: row.source.sourceDigest },
  }));
  const locators = sources.map(({ underlayId, measurementId }) => [underlayId, measurementId]);
  locators.sort((x, y) => canonicalJson(x) < canonicalJson(y) ? -1 : 1);
  const key = PREFIX + hash(locators).slice("sha256:".length);
  const basisDigest = hash({ modelId: model.modelId, level: { id: level.id, elevationMm: level.elevationMm },
    orderedRows: parsed.data, measurements: [a.row, b.row] });
  const candidate = model.elements[asElementId(key)];
  const saved = candidate?.kind === "determination" && candidate.determination.key === key &&
    candidate.determination.subject.kind === "model" ? candidate : undefined;
  const savedBasis = saved?.determination.inputs.find((input) => input.key === "quantity.pdf_candidate.basis")?.value;
  const savedReason = saved?.determination.inputs.find((input) => input.key === "quantity.pdf_candidate.reason")?.value;
  const savedScopes = saved?.determination.inputs.filter((input) => input.key === "quantity.pdf_candidate.scope")
    .flatMap(({ elementId, value }) => elementId && typeof value === "string" ? [{ underlayId: elementId, scopeId: value }] : []) ?? [];
  return { status: "reviewable" as const, key, basisDigest, evidence, sources,
    saved: saved ? { id: saved.id, state: savedBasis === basisDigest && saved.determination.status === "recorded"
      ? "current" as const : "different_basis" as const, disposition: saved.determination.value,
      candidateReason: typeof savedReason === "string" ? savedReason : undefined, scopes: savedScopes } : undefined };
}

export type PdfCandidateReview = ReturnType<typeof inspectPdfCandidatePair>;

export function preparePdfCandidateDisposition(model: CandidateModel, pair: PdfCandidatePair, raw: PdfCandidateChoice) {
  const choice = choiceSchema.safeParse(raw);
  if (!choice.success) return withheld("Select the disposition and exact item scope IDs, name the reviewer, and state why.");
  const view = inspectPdfCandidatePair(model, pair);
  if (view.status === "withheld") return view;
  const { basisDigest, disposition, scopeIds, candidateReason, reason, decidedBy } = choice.data;
  if (basisDigest !== view.basisDigest) return withheld("The observed pair or its order changed. Inspect it again before recording a disposition.");
  if (view.saved) return withheld("This pair already has a saved disposition. Read the recorded decision in the Storybook.");
  const same = scopeIds[0] === scopeIds[1];
  if ((disposition === "same_scope" && !same) || (disposition === "different_scopes" && same))
    return withheld("The explicit item scope IDs do not agree with the disposition.");
  if (disposition === "same_scope" && (view.evidence === "incomparable" || view.evidence === "no_shared_geometry"))
    return withheld("A same-scope disposition needs comparable kinds and shared registered geometry.");
  if (candidateReason === "equivalent_shift" && view.evidence !== "equivalent_geometry")
    return withheld("An equivalent shift needs matching registered geometry.");
  if (candidateReason === "distinct_overlap" && (disposition !== "different_scopes" || !["overlap", "equivalent_geometry"].includes(view.evidence)))
    return withheld("A distinct overlap needs different scopes and shared registered geometry.");
  const inputs: InputRef[] = [
    { key: "quantity.pdf_candidate.basis", value: basisDigest },
    { key: "quantity.pdf_candidate.reason", value: candidateReason },
    { key: "quantity.pdf_candidate.geometry", value: view.evidence },
  ];
  for (const [i, source] of view.sources.entries()) {
    const evidence = documentEvidenceOf({ assetRef: source.source.ref, digest: source.source.sourceDigest, reading: "direct",
      locator: { kind: "pdf_page", page: source.source.page } });
    if (!evidence) return withheld("Use a retained project asset id and page for each original PDF. Paths and URLs can't be saved as evidence.");
    inputs.push(
      { key: "quantity.pdf_candidate.measurement", elementId: source.underlayId, value: source.measurementId, evidence },
      { key: "quantity.pdf_candidate.scope", elementId: source.underlayId, value: scopeIds[i]! },
    );
  }
  return { status: "prepared" as const, input: { determinationId: view.key, key: view.key, subject: { kind: "model" as const },
    title: "PDF candidate pair disposition", value: disposition, inputs, reasoning: reason, decidedBy, status: "recorded" as const } };
}
