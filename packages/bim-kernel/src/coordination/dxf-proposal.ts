// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import { drawingCoordinateTransform, normalizeDrawingFeatures, restoreDrawingCoordinates } from "./coordinate-setup";
import type { AlignedDrawingReviewInput } from "./aligned-drawing-review";
import { drawingDxfUnitCode } from "./drawing-intake";
import type { SitePoint } from "../site";

export const DXF_PROPOSAL_LAYER = "MUTINY-PROPOSED";
const finite = z.number().finite().min(-1e10).max(1e10);
const point = z.object({ x: finite, y: finite, z: finite }).strict();
const text = z.string().regex(/^[A-Za-z0-9._$-]{1,70}$/);
const target = z.string().trim().min(1).max(255).regex(/^[^<>/\\":;?*|=,\u0000-\u001f]+$/u);
const draftSchema = z.object({
  toleranceMm: z.number().min(0.001).max(1000),
  lines: z.array(z.object({ id: text, targetLayer: target, startMm: point, endMm: point }).strict()).min(1).max(200),
}).strict();
export type DxfProposalDraft = z.input<typeof draftSchema>;
type Line = { readonly startMm: SitePoint; readonly endMm: SitePoint };
type DraftLine = Line & { readonly id: string; readonly targetLayer: string };
const hash = (source: string) => `sha256:${sha256HexOf(source)}`;
const axis = (p: SitePoint, q: SitePoint) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
const sameLine = (a: Line, b: Line, tol: number) => (
  (axis(a.startMm, b.startMm) <= tol && axis(a.endMm, b.endMm) <= tol) ||
  (axis(a.startMm, b.endMm) <= tol && axis(a.endMm, b.startMm) <= tol)
);
const order = (a: DraftLine, b: DraftLine) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const sameLayer = (a: string | null, b: string) => a?.normalize("NFC").toUpperCase() === b.normalize("NFC").toUpperCase();

function decimal(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) > 1e12) throw new Error("The requested line is outside the supported DXF coordinate range.");
  // Use fixed-point coordinates regardless of the host's locale and canonicalize signed zero.
  const fixed = value.toFixed(12);
  return Number(fixed) === 0 ? "0" : fixed.replace(/0+$/u, "").replace(/\.$/u, "");
}

function encodeDxf(code: number, marks: readonly { readonly start: SitePoint; readonly end: SitePoint }[]) {
  const rows: (string | number)[] = [0, "SECTION", 2, "HEADER", 9, "$ACADVER", 1, "AC1015", 9, "$INSUNITS", 70, code, 0, "ENDSEC",
    0, "SECTION", 2, "TABLES", 0, "TABLE", 2, "LAYER", 5, "10", 330, "0", 100, "AcDbSymbolTable", 70, 1,
    0, "LAYER", 5, "11", 330, "10", 100, "AcDbSymbolTableRecord", 100, "AcDbLayerTableRecord",
    2, DXF_PROPOSAL_LAYER, 70, 0, 62, 3, 6, "CONTINUOUS", 0, "ENDTAB", 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES"];
  for (const [i, { start, end }] of marks.entries()) rows.push(0, "LINE", 5, (4096 + i).toString(16).toUpperCase(),
    100, "AcDbEntity", 8, DXF_PROPOSAL_LAYER, 100, "AcDbLine", 10, decimal(start.x), 20, decimal(start.y), 30, decimal(start.z),
    11, decimal(end.x), 21, decimal(end.y), 31, decimal(end.z));
  return [...rows, 0, "ENDSEC", 0, "EOF", ""].join("\n");
}

export function previewDxfProposal(base: AlignedDrawingReviewInput, input: unknown) {
  if (base.receipt.source.format !== "dxf") throw new Error("A DXF proposal needs an accepted DXF drawing as its base.");
  const accepted = restoreDrawingCoordinates(base.receipt, base.coordinates), { setup } = accepted;
  const unitCode = drawingDxfUnitCode(setup.sourceUnit);
  if (unitCode === undefined) throw new Error("This reviewed source unit has no supported DXF unit declaration.");
  if (base.receipt.layers.some((layer) => sameLayer(layer, DXF_PROPOSAL_LAYER))) throw new Error("The base drawing already uses the reserved proposal layer.");
  const draft = draftSchema.parse(input), lines = draft.lines.sort(order);
  const ids = new Set<string>();
  for (const mark of lines) {
    if (ids.has(mark.id)) throw new Error(`Proposal ID ${mark.id} is repeated.`);
    ids.add(mark.id);
    if (sameLayer(mark.targetLayer, DXF_PROPOSAL_LAYER)) throw new Error("Select the author's target layer, not the separate proposal layer.");
    if (axis(mark.startMm, mark.endMm) <= 2 * draft.toleranceMm) throw new Error(`Proposal ${mark.id} is too short for the chosen tolerance.`);
  }
  const transform = drawingCoordinateTransform(setup);
  const sourcePoint = (p: SitePoint): SitePoint => {
    const raw = transform.toSource(p);
    const encoded = { x: Number(decimal(raw.x)), y: Number(decimal(raw.y)), z: Number(decimal(raw.z)) };
    if (axis(p, transform.toModelMm(encoded)) > draft.toleranceMm / 2) {
      throw new Error("The drawing coordinates cannot represent a requested endpoint at the selected tolerance.");
    }
    return encoded;
  };
  const sourceLines = lines.map((mark) => ({ id: mark.id, start: sourcePoint(mark.startMm), end: sourcePoint(mark.endMm) }));
  const dxf = encodeDxf(unitCode, sourceLines);
  const receipt = {
    schema: "mutiny-dxf-proposal/v1" as const, modelFrame: setup.frame,
    source: { key: base.receipt.source.key, revision: base.receipt.source.revision, sha256: base.receipt.source.digest, receiptId: base.receipt.id },
    coordinateSetupId: accepted.id, sourceUnit: setup.sourceUnit, controlPoints: setup.controlPoints,
    layer: DXF_PROPOSAL_LAYER, toleranceMm: draft.toleranceMm, lines, sourceLines, dxfSha256: hash(dxf),
  };
  return { receipt: { ...receipt, approvalId: hash(canonicalJson(receipt)) }, dxf };
}

/** Printable overlay-only preview in the actual DXF coordinates, not a rescaled drawing. */
export function dxfProposalPreviewSvg(receipt: ReturnType<typeof previewDxfProposal>["receipt"]): string {
  const marks = receipt.sourceLines, controls = receipt.controlPoints.map((c) => c.source);
  const nodes = [...marks.flatMap(({ start, end }) => [start, end]), ...controls];
  const lowX = Math.min(...nodes.map((p) => p.x)), lowY = Math.min(...nodes.map((p) => -p.y));
  const spanX = Math.max(...nodes.map((p) => p.x)) - lowX, spanY = Math.max(...nodes.map((p) => -p.y)) - lowY;
  const pad = Math.max(Math.max(spanX, spanY) * 0.04, 1e-8), marker = pad * 0.22;
  const lines = marks.map(({ start, end }) => `<line x1="${start.x}" y1="${-start.y}" x2="${end.x}" y2="${-end.y}"/>`);
  const points = controls.map(({ x, y }) => `<path d="M ${x - marker} ${-y} h ${marker * 2} M ${x} ${-y - marker} v ${marker * 2}"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${lowX - pad} ${lowY - pad} ${spanX + pad * 2} ${spanY + pad * 2}"><title>DXF proposal only · lines and reviewed control marks</title><g fill="none" stroke="black" stroke-width="${pad * 0.13}">${lines.join("")}</g><g fill="none" stroke="black" stroke-width="${pad * 0.045}">${points.join("")}</g></svg>\n`;
}

type Seg = Line & { readonly layer: string | null; readonly entityId: string; readonly segment: number };
function segments(input: AlignedDrawingReviewInput): Seg[] {
  return normalizeDrawingFeatures(input.receipt, input.coordinates).features.flatMap((f) => f.points.flatMap((startMm, segment) => {
    const endMm = f.points[segment + 1] ?? (f.closed ? f.points[0] : undefined);
    return endMm === undefined ? [] : [{ startMm, endMm, layer: f.layer, entityId: f.id, segment }];
  }));
}

/** Report witnessed geometry changes. A geometry match never becomes an approval. */
export function reviewDxfProposalAdoption(base: AlignedDrawingReviewInput, next: AlignedDrawingReviewInput, input: unknown, approvalId: string) {
  const { receipt } = previewDxfProposal(base, input);
  if (approvalId !== receipt.approvalId) throw new Error("The source or selected proposals changed. Review the exact overlay first.");
  if (next.receipt.source.format !== "dxf" || next.receipt.source.key !== receipt.source.key || next.receipt.source.discipline !== base.receipt.source.discipline
    || next.receipt.source.status === "superseded" || next.receipt.source.revision === receipt.source.revision || next.receipt.source.digest === receipt.source.sha256) {
    throw new Error("Choose a newly issued DXF revision of the same drawing, not the overlay or prior bytes.");
  }
  const setup = restoreDrawingCoordinates(next.receipt, next.coordinates).setup;
  if (canonicalJson(setup.frame) !== canonicalJson(base.coordinates.setup.frame) || canonicalJson(setup.site) !== canonicalJson(base.coordinates.setup.site)) {
    throw new Error("The returned drawing must use the same reviewed model, level and site frame.");
  }
  const before = segments(base), after = segments(next);
  const matching = (rows: readonly Seg[], line: DraftLine, layer: string = line.targetLayer) => rows.filter((s) => sameLayer(s.layer, layer) && sameLine(line, s, receipt.toleranceMm));
  const witnesses = (rows: readonly Seg[]) => rows.map(({ entityId, segment, layer }) => ({ entityId, segment, layer }));
  const maps = receipt.lines.map((line) => ({ line, old: matching(before, line), current: matching(after, line), overlay: matching(after, line, DXF_PROPOSAL_LAYER) }));
  const counts = new Map<Seg, number>();
  for (const { current } of maps) for (const seg of current) counts.set(seg, (counts.get(seg) ?? 0) + 1);
  const rows = maps.map(({ line, old, current, overlay }) => ({
    id: line.id, layer: line.targetLayer,
    status: old.length ? "already-present" : current.length > 1 || current.some((s) => (counts.get(s) ?? 0) > 1) ? "ambiguous"
      : current.length === 1 ? "matched-in-return" : overlay.length > 0 ? "proposal-layer-only" : "not-observed",
    previous: witnesses(old), returned: witnesses(current), overlay: witnesses(overlay),
  }));
  return { proposalId: approvalId, before: receipt.source, after: { id: next.receipt.id, revision: next.receipt.source.revision, sha256: next.receipt.source.digest },
    rows, coverage: { before: base.receipt.geometry, returned: next.receipt.geometry }, warnings: [
      ...base.receipt.warnings.map((w) => `Earlier drawing: ${w}`),
      ...base.receipt.references.map((r) => `Earlier drawing reference ${r.name} was not inspected for proposed lines.`),
      ...next.receipt.warnings.map((w) => `Returned drawing: ${w}`),
      ...next.receipt.references.map((r) => `Returned drawing reference ${r.name} was not inspected for proposed lines.`),
    ], applied: false as const };
}
