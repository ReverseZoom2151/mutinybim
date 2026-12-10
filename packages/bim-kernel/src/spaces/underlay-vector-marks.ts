// SPDX-License-Identifier: Apache-2.0
import { parseContentDigest, sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import type { ModelState } from "../types";
import type { UnderlayVectorData } from "./types";

export type VectorTransform = "uniform_scale" | "mirror";
type Turn = 0 | 90 | 180 | 270;
type Classification = "exact" | "quarter_turn" | "scaled" | "mirrored" | "scaled_mirror";

export interface UnderlayVectorMarkReviewSpec {
  readonly underlayId: string;
  /** Digest of original bytes supplied by the reviewing host, not a rendered preview digest. */
  readonly verifiedOriginalDigest: string;
  /** One-based stored segment indices in traversal order. Pick two disjoint open chains from this page. */
  readonly exemplar: readonly number[];
  readonly candidate: readonly number[];
  readonly allowQuarterTurns?: boolean;
  readonly review?: { readonly basisDigest: string; readonly allow: readonly VectorTransform[] };
}

export type UnderlayVectorMarkReview =
  | { readonly classification: "raster" | "vector_unavailable" | "unverified_source" | "ambiguous" | "no_match";
      readonly reason: string; readonly eligibleForReview: false }
  | { readonly classification: Classification; readonly eligibleForReview: boolean; readonly reason: string;
      readonly basisDigest: string; readonly source: { readonly underlayId: string; readonly page: number; readonly originalDigest: string };
      readonly orientations: readonly { readonly quarterTurnDeg: Turn; readonly mirrored: boolean; readonly scale: number }[] };

type Coord = readonly [bigint, bigint];
type Segment = readonly [Coord, Coord];
const turns = [0, 90, 180, 270] as const;
const bound = 1_000_000;
const maxSegments = 16;
const equal = (a: Coord, b: Coord) => a[0] === b[0] && a[1] === b[1];
const distinct = (ids: readonly number[]) => new Set(ids).size === ids.length;
const abs = (n: bigint) => n < 0n ? -n : n;

/** PDF intake stores exact thousandths of a point. Refuse coordinates outside that precision rather than snapping them. */
function coord(x: number, y: number): Coord | null {
  if (![x, y].every(n => Number.isFinite(n) && Math.abs(n) <= bound && Math.round(n * 1000) / 1000 === n)) return null;
  return [BigInt(Math.round(x * 1000)), BigInt(Math.round(y * 1000))];
}

function chain(vectors: UnderlayVectorData, ids: readonly number[]) {
  if (ids.length < 2 || ids.length > maxSegments || !distinct(ids) || !ids.every(n => Number.isInteger(n) && n > 0)) return null;
  const raw = ids.map(n => vectors.segments[n - 1]);
  const layer = raw[0]?.[4];
  if (layer === undefined || !vectors.layers[layer]) return null;
  const edges: Segment[] = [];
  for (const edge of raw) {
    if (!edge || edge[4] !== layer) return null;
    const a = coord(edge[0], edge[1]), b = coord(edge[2], edge[3]);
    if (!a || !b || equal(a, b)) return null;
    edges.push([a, b]);
  }
  const walks = [edges[0]!, [edges[0]![1], edges[0]![0]] as Segment].flatMap((start) => {
    const points = [...start];
    for (const [a, b] of edges.slice(1)) {
      const current = points[points.length - 1]!;
      if (equal(a, current)) points.push(b);
      else if (equal(b, current)) points.push(a);
      else return [];
    }
    return [points];
  });
  const points = walks[0];
  if (walks.length !== 1 || !points || new Set(points.map(p => p.join(","))).size !== points.length) return null;
  // A single straight mark cannot provide an independent handedness witness.
  const a = points[0]!, b = points[1]!;
  if (!points.slice(2).some(c => (b[0] - a[0]) * (c[1] - a[1]) !== (b[1] - a[1]) * (c[0] - a[0]))) return null;
  return { points, raw, layer };
}

function separated(a: readonly Coord[], b: readonly Coord[]): boolean {
  return [0, 1].some((i) => a.every(p => b.every(q => p[i]! < q[i]!)) || b.every(p => a.every(q => p[i]! < q[i]!)));
}

function transform([rawX, y]: Coord, turn: Turn, mirror: boolean): Coord {
  const x = mirror ? -rawX : rawX;
  return turn === 90 ? [-y, x] : turn === 180 ? [-x, -y] : turn === 270 ? [y, -x] : [x, y];
}

function deltas(points: readonly Coord[]): readonly bigint[] {
  const first = points[0]!;
  return points.flatMap(p => [p[0] - first[0], p[1] - first[1]]);
}

function ratio(from: readonly bigint[], to: readonly bigint[]) {
  const k = from.findIndex(n => n !== 0n);
  if (k < 0) return null;
  const numerator = to[k]!, denominator = from[k]!;
  if (numerator * denominator <= 0n || !from.every((n, i) => n * numerator === to[i]! * denominator)) return null;
  const n = abs(numerator), d = abs(denominator);
  return { scale: Number(n) / Number(d), properSize: n === d, bounded: n * 2n >= d && n <= d * 2n };
}

function unavailable(classification: Extract<UnderlayVectorMarkReview, {eligibleForReview: false}>["classification"], reason: string): UnderlayVectorMarkReview {
  return { classification, reason, eligibleForReview: false };
}

/** Compare two explicit source-coordinate chains. No OCR, grouping, object inference, counts or model writes. */
export function reviewUnderlayVectorMarks(model: ModelState, spec: UnderlayVectorMarkReviewSpec): UnderlayVectorMarkReview {
  const row = model.elements[spec.underlayId];
  if (!row || row.kind !== "drawing_underlay" || ("deleted" in row && row.deleted)) return unavailable("vector_unavailable", "Read the named saved underlay.");
  if (row.source.format === "image") return unavailable("raster", "The source is an image. Raster recognition was not attempted.");
  const page = row.source.page;
  if (row.source.format !== "pdf" || !page || !Number.isInteger(page) || page < 1 || !row.vectors?.segments.length) {
    return unavailable("vector_unavailable", "No stored planar vector evidence on this PDF page. The source may be raster, blank or unsupported.");
  }
  const originalDigest = row.source.sourceFileDigest;
  if (!originalDigest || typeof spec.verifiedOriginalDigest !== "string" || parseContentDigest(spec.verifiedOriginalDigest) === null || spec.verifiedOriginalDigest !== originalDigest) {
    return unavailable("unverified_source", "The host's verified original-file digest must match the saved original pin, not a preview digest.");
  }
  if (!Array.isArray(spec.exemplar) || !Array.isArray(spec.candidate) || spec.exemplar.length > maxSegments || spec.candidate.length > maxSegments) {
    return unavailable("ambiguous", "Select two explicit chains of 2 to 16 segments each.");
  }
  const a = chain(row.vectors, spec.exemplar), b = chain(row.vectors, spec.candidate);
  if (!a || !b || a.layer !== b.layer || !distinct([...spec.exemplar, ...spec.candidate]) || !separated(a.points, b.points)) {
    return unavailable("ambiguous", "Both selections need disjoint, connected, bent open chains on the same captured layer, at stored PDF precision.");
  }
  if (a.points.length !== b.points.length) return unavailable("no_match", "Vertex counts differ. Split, merged or reflowed marks are not equivalent.");
  const samples = [deltas(b.points), deltas([...b.points].reverse())];
  const matches = [false, true].flatMap(mirrored => turns.flatMap(quarterTurnDeg => {
    const from = deltas(a.points.map(p => transform(p, quarterTurnDeg, mirrored)));
    return samples.flatMap(to => {
      const matched = ratio(from, to);
      return matched ? [{ ...matched, mirrored, quarterTurnDeg }] : [];
    });
  }));
  const rigid = matches.filter(m => !m.mirrored && m.properSize);
  const same = rigid.filter(m => m.quarterTurnDeg === 0);
  const transformed = matches.filter(m => m.mirrored || !m.properSize);
  const choices = same.length ? same : rigid.length ? rigid : transformed;
  if (!choices.length) return unavailable("no_match", "The exact coordinates do not match a supported transform.");
  const kinds = new Set(choices.map(m => m.mirrored ? m.properSize ? "mirrored" : "scaled_mirror" : m.properSize ? m.quarterTurnDeg === 0 ? "exact" : "quarter_turn" : "scaled"));
  const classification = [...kinds][0]!;
  if (kinds.size !== 1) return unavailable("ambiguous", "More than one transform class fits this shape. It is not eligible.");
  const basisDigest = "sha256:" + sha256HexOf(canonicalJson(["pdf-vector-mark-review-v1", model.modelId, model.revision,
    row.id, row.version, row.source, row.vectors.layers[a.layer], spec.exemplar, a.raw, spec.candidate, b.raw]));
  const source = { underlayId: row.id, page, originalDigest };
  const reviewed = spec.review?.basisDigest === basisDigest && Array.isArray(spec.review.allow);
  const scaleAllowed = reviewed && spec.review!.allow.includes("uniform_scale");
  const mirrorAllowed = reviewed && spec.review!.allow.includes("mirror");
  const inRange = choices.every(m => m.bounded);
  const eligibleForReview = classification === "exact" ||
    (classification === "quarter_turn" && spec.allowQuarterTurns === true) ||
    (inRange && (classification === "mirrored" ? mirrorAllowed : classification === "scaled" ? scaleAllowed : classification === "scaled_mirror" && scaleAllowed && mirrorAllowed));
  const orientations = [...new Map(choices.map(({ quarterTurnDeg, mirrored, scale }) =>
    [String(quarterTurnDeg) + ":" + String(mirrored) + ":" + String(scale), { quarterTurnDeg, mirrored, scale }])).values()];
  const reason = eligibleForReview ? "The selected stored coordinates match. This is review evidence, not an accepted mark or count." :
    !inRange ? "The exact scale is outside the review range of one-half to twice the exemplar size." :
    classification === "quarter_turn" ? "A right-angle match requires explicit opt-in." :
    "This nonrigid match requires fresh review of these exact source and selection pins and explicit permission for each transform.";
  return { classification, eligibleForReview, reason, basisDigest, source, orientations };
}
