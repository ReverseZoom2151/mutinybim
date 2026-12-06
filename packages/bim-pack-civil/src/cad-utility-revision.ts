// SPDX-License-Identifier: Apache-2.0
import { pipeDims, type ModelState } from "@permitzip/bim-kernel";
import { END_INVERT_KEY, OUTER_DIAMETER_KEY, START_INVERT_KEY, VERTICAL_OFFSET_KEY } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { CIVIL_STORM_SERVICE } from "./ids";
import { GRADING_SURFACE_KIND, gradingSurfaceQuery } from "./surfaces";
import { UTILITY_SERVICE } from "./utility-catalog";

const id = z.string().min(1).max(200);
const mm = z.number().finite().min(-1e10).max(1e10);
export const cadUtilityReviewBasis = z.strictObject({
  schema: z.literal("civil.cad-utility-revision-basis/v1"),
  nativeSha512: z.string().regex(/^[a-f0-9]{128}$/),
  baselineSha512: z.string().regex(/^[a-f0-9]{128}$/),
  revisedSha512: z.string().regex(/^[a-f0-9]{128}$/),
  datum: id,
  surfaceId: id,
  unit: z.enum(["mm", "cm", "m"]),
  offsetMm: z.tuple([mm, mm, mm]),
  bindings: z.array(z.strictObject({ segmentId: id, layer: id, zReference: z.enum(["invert", "centerline", "crown"]) })).min(1).max(32),
}).refine(({ bindings }) => new Set(bindings.map((row) => row.segmentId)).size === bindings.length &&
  new Set(bindings.map((row) => row.layer)).size === bindings.length, "Use distinct segments and a dedicated layer for each binding.");

type Point = readonly [number, number, number];
type Line = readonly [Point, Point];
export interface CadUtilityRevision {
  readonly lines: ReadonlyMap<string, readonly Line[]>;
  readonly flattenedLayers: ReadonlySet<string>;
}

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const dx = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const slope = ([a, b]: Line) => dx(a, b) > 0 ? 100 * (b[2] - a[2]) / dx(a, b) : null;

/** Reconcile explicitly bound lines only. CAD never establishes or edits a model connection. */
export function reviewCadUtilityRevision(model: ModelState, baseline: CadUtilityRevision, revised: CadUtilityRevision, input: unknown) {
  const basis = cadUtilityReviewBasis.parse(input);
  const el = (id: string) => Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
  const surface = el(basis.surfaceId);
  const terrain = surface && String(surface.kind) === GRADING_SURFACE_KIND ? gradingSurfaceQuery(surface) : null;
  if (!terrain || !surface) throw new Error("The selected native grading surface cannot be read.");
  const scale = { mm: 1, cm: 10, m: 1000 }[basis.unit];
  const transform = (p: Point): Point => [p[0] * scale + basis.offsetMm[0], p[1] * scale + basis.offsetMm[1], p[2] * scale + basis.offsetMm[2]];
  const rows = basis.bindings.map(({ segmentId, layer, zReference }) => {
    const seg = el(segmentId);
    if (seg?.kind !== "run_segment" || seg.domain !== "pipe" || seg.size.shape !== "pipe" || seg.flex) throw new Error("Select a straight native pipe: " + segmentId);
    const system = el(seg.systemId);
    const level = el(seg.levelId);
    if (system?.kind !== "mep_system" || ![UTILITY_SERVICE.water, UTILITY_SERVICE.sanitary, CIVIL_STORM_SERVICE].includes(system.systemKind ?? "")) throw new Error("Select a native water, sanitary or storm system pipe: " + segmentId);
    if (level?.kind !== "level" || !finite(level.elevationMm)) throw new Error("Cannot read the pipe level: " + segmentId);
    const dims = pipeDims(seg.size);
    const override = seg.values?.[OUTER_DIAMETER_KEY];
    const od = Object.hasOwn(seg.values ?? {}, OUTER_DIAMETER_KEY) ? override : dims.listed ? dims.odMm : null;
    if (!finite(od) || od <= 0) throw new Error("Cannot read pipe outer diameter: " + segmentId);
    const offset = seg.values?.[VERTICAL_OFFSET_KEY] ?? 0;
    const startInvert = seg.values?.[START_INVERT_KEY];
    const endInvert = seg.values?.[END_INVERT_KEY];
    const recorded = Object.hasOwn(seg.values ?? {}, START_INVERT_KEY) || Object.hasOwn(seg.values ?? {}, END_INVERT_KEY);
    if (!finite(offset) || (recorded && (!finite(startInvert) || !finite(endInvert)))) throw new Error("Cannot read a complete native elevation basis: " + segmentId);
    const center = level.elevationMm + offset;
    const native: Line = [
      [seg.start.x, seg.start.y, finite(startInvert) ? startInvert : center + seg.start.z - od / 2],
      [seg.end.x, seg.end.y, finite(endInvert) ? endInvert : center + seg.end.z - od / 2],
    ];
    if (!native.every((p) => p.every(finite)) || !slopeIsKnown(native)) throw new Error("Cannot read a horizontal pipe span: " + segmentId);
    const facts = (line: Line) => ({
      startAtInvertMm: line[0], endAtInvertMm: line[1], signedSlopePct: slope(line),
      endpointCoverMm: line.map(([x, y, z]) => {
        const elevation = terrain.elevationAt(x, y);
        return finite(elevation) ? elevation - z - od : null;
      }),
    });
    const nativeFacts = facts(native);
    const review = (source: CadUtilityRevision) => {
      const lines = source.lines.get(layer) ?? [];
      if (source.flattenedLayers.has(layer)) return { state: "2d_or_mixed_source_review" as const, lineCount: lines.length };
      if (lines.length !== 1) return { state: lines.length ? "possible_split_or_multiple_lines" as const : "missing_line" as const, lineCount: lines.length };
      const a = transform(lines[0]![0]);
      const b = transform(lines[0]![1]);
      const direct = dx(native[0], a) + dx(native[1], b);
      const reverse = dx(native[0], b) + dx(native[1], a);
      if (Math.abs(direct - reverse) < 1e-6) return { state: "orientation_unknown" as const, lineCount: 1 };
      const toInvert = ([x, y, z]: Point): Point => [x, y, z - (zReference === "crown" ? od : zReference === "centerline" ? od / 2 : 0)];
      const line: Line = direct < reverse ? [toInvert(a), toInvert(b)] : [toInvert(b), toInvert(a)];
      if (!line.every((p) => p.every(finite)) || !slopeIsKnown(line)) return { state: "span_unknown" as const, lineCount: 1 };
      return { state: "compared" as const, lineCount: 1, ...facts(line),
        endpointHorizontalDeltaMm: line.map((p, index) => dx(p, native[index]!)),
        endpointInvertDeltaMm: line.map((p, index) => p[2] - native[index]![2]),
      };
    };
    const before = review(baseline);
    const after = review(revised);
    const revisionDelta = before.state === "compared" && after.state === "compared"
      ? { startInvertMm: after.endpointInvertDeltaMm[0]! - before.endpointInvertDeltaMm[0]!,
          endInvertMm: after.endpointInvertDeltaMm[1]! - before.endpointInvertDeltaMm[1]! }
      : null;
    return { segmentId, segmentVersion: seg.version, layer, serviceKind: system.systemKind, zReference, nativeInvertBasis: recorded ? "recorded_pair" : "pipe_geometry",
      outsideDiameterMm: od, native: nativeFacts, baseline: before, revised: after, revisionDelta,
      savedEndpointLinks: { start: seg.links.start?.elementId ?? null, end: seg.links.end?.elementId ?? null },
      sourceConnections: "not_established" };
  });
  return { schema: "civil.cad-utility-revision-review/v1", modelRevision: model.revision, surfaceId: surface.id, surfaceVersion: surface.version,
    datum: basis.datum, sourceUnit: basis.unit, offsetMm: basis.offsetMm, nativeSha512: basis.nativeSha512,
    baselineSha512: basis.baselineSha512, revisedSha512: basis.revisedSha512, purpose: "review_only", rows };
}

function slopeIsKnown(line: Line): boolean { return finite(slope(line)); }
