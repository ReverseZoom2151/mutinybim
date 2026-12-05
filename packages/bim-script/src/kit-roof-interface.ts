import { clipPolygonToConvex, clipPolygonToPieces, decomposePolygonConvex, partFootprint, signedPolygonArea, type ConvexClipPiece, type Vec2 } from "@permitzip/bim-kernel";
import { type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { handoffSource, handoffValue, savedHandoff, type HandoffSourcePin, type HandoffSourceReceipt, type HandoffSnapshot, type HandoffValue } from "./handoff-evidence";

type MeasuredPoint = { readonly x: Measure; readonly y: Measure };
type Area = HandoffValue<"area">;
type Point = { readonly x: HandoffValue<"length">; readonly y: HandoffValue<"length"> };
export interface RoofReservation {
  readonly id: string;
  readonly purpose: "access" | "clearance";
  readonly min: MeasuredPoint;
  readonly max: MeasuredPoint;
}

export interface RoofInstallation {
  readonly id: string;
  readonly identity: { readonly kind: "equipment"; readonly partId: string } | {
    readonly kind: "array"; readonly outline: readonly MeasuredPoint[]; readonly moduleArea?: Measure; readonly source: HandoffSourcePin;
  };
  readonly loads?: { readonly source: HandoffSourcePin; readonly installedMass?: Measure; readonly specifiedWeight?: Measure; readonly loadCase: string };
}

export interface RoofInterfaceSpec {
  readonly expected?: HandoffSnapshot;
  readonly roofId: string;
  readonly reserve?: readonly RoofReservation[];
  readonly installations?: readonly RoofInstallation[];
}

export interface RoofInterfaceReport {
  readonly schema: "roof-structural-interface/1";
  readonly snapshot: HandoffSnapshot;
  readonly purpose: "plan_coordination_only";
  readonly roof: {
    readonly id: string; readonly levelId: string | null;
    readonly planArea: Area | null; readonly reservedPlanArea: Area | null; readonly usablePlanArea: Area | null;
  };
  readonly reserve: readonly {
    readonly id: string; readonly purpose: RoofReservation["purpose"]; readonly outline: readonly Point[]; readonly onRoofPlanArea: Area | null;
  }[];
  readonly installations: readonly {
    readonly id: string; readonly kind: RoofInstallation["identity"]["kind"]; readonly partId: string | null;
    readonly source: HandoffSourceReceipt | null; readonly outline: readonly Point[]; readonly footprintPlanArea: Area | null;
    readonly outsideRoofPlanArea: Area | null; readonly moduleArea: Area | null; readonly reservedOverlaps: readonly string[];
    readonly loadInput: {
      readonly source: HandoffSourceReceipt; readonly installedMass: HandoffValue<"mass"> | null;
      readonly specifiedWeight: HandoffValue<"force"> | null; readonly loadCase: string;
    } | null;
    readonly unresolved: readonly string[];
  }[];
  readonly unresolved: readonly string[];
}

type Rect = { readonly min: Vec2; readonly max: Vec2 };
type RoofPlacement = { readonly levelId: string; readonly outline: readonly Vec2[]; readonly holes: readonly (readonly Vec2[])[] };
const MAX_RESERVE = 12;
const AREA_TOL = 1; // One square millimetre of clipping noise, not an engineering clearance.
const areaMm2 = (polygon: readonly Vec2[]) => Math.abs(signedPolygonArea(polygon));
const m2 = (mm2: number): Area => ({ kind: "area", unit: "m2", value: mm2 / 1e6 });
const mm = (value: number): HandoffValue<"length"> => ({ kind: "length", unit: "mm", value });
const display = (outline: readonly Vec2[]) => outline.map((p): Point => ({ x: mm(p.x), y: mm(p.y) }));
const corners = ({ min, max }: Rect): Vec2[] => [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];

function readPoint(p: MeasuredPoint): Vec2 | null {
  const x = handoffValue(p.x, "length", "mm"), y = handoffValue(p.y, "length", "mm");
  return x && y ? { x: x.value, y: y.value } : null;
}

/** An explicit simple convex outline. Check every vertex against every supporting edge. */
function convexPlan(pts: readonly Vec2[]): boolean {
  const sign = Math.sign(signedPolygonArea(pts));
  if (pts.length < 3 || !sign || new Set(pts.map((p) => JSON.stringify([p.x, p.y]))).size !== pts.length) return false;
  return pts.every((a, i) => {
    const b = pts[(i + 1) % pts.length]!;
    return pts.every((q) => sign * ((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) >= -1e-6);
  });
}

function coverageOnRoof(poly: readonly Vec2[], roof: readonly ConvexClipPiece[], holes: readonly (readonly ConvexClipPiece[])[]) {
  const clipped = (pieces: readonly ConvexClipPiece[]) => clipPolygonToPieces(poly, pieces).reduce((sum, p) => sum + areaMm2(p), 0);
  return Math.max(0, clipped(roof) - holes.reduce((sum, hole) => sum + clipped(hole), 0));
}

function intersectPieces(a: readonly ConvexClipPiece[], b: readonly ConvexClipPiece[]): number {
  return a.reduce((sum, p) => sum + clipPolygonToPieces(p.vertices, b).reduce((s, q) => s + areaMm2(q), 0), 0);
}

/** The reserved rectangles form a bounded grid. Sum disjoint cells so overlaps count only once. */
function reservedUnion(rects: readonly Rect[], insideRoof: (poly: readonly Vec2[]) => number): number {
  const x = [...new Set(rects.flatMap((r) => [r.min.x, r.max.x]))].sort((a, b) => a - b);
  const y = [...new Set(rects.flatMap((r) => [r.min.y, r.max.y]))].sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < x.length; i++) for (let j = 1; j < y.length; j++) {
    const cell = { min: { x: x[i - 1]!, y: y[j - 1]! }, max: { x: x[i]!, y: y[j]! } };
    if (rects.some(({ min, max }) => cell.min.x >= min.x && cell.min.y >= min.y && cell.max.x <= max.x && cell.max.y <= max.y)) {
      total += insideRoof(corners(cell));
    }
  }
  return total;
}

/** Read model roof geometry and projected installation envelopes without loading or designing the roof. */
export function roofInterface(ctx: ScriptContext, spec: RoofInterfaceSpec): RoofInterfaceReport {
  if ((spec.reserve?.length ?? 0) > MAX_RESERVE || (spec.installations?.length ?? 0) > 30) {
    throw new ScriptRunError(`Give at most ${MAX_RESERVE} reserved zones and 30 installations per roof interface.`);
  }
  const unique = (ids: readonly string[]) => ids.every((id) => id.trim()) && new Set(ids).size === ids.length;
  if (!unique((spec.reserve ?? []).map((r) => r.id)) || !unique((spec.installations ?? []).map((r) => r.id))) {
    throw new ScriptRunError("Give each reserved zone and each installation its own non-empty ID.");
  }
  return savedHandoff(ctx, "building.roofInterface", spec.expected, (model) => {
    const placement = ctx.read<RoofPlacement | null>("architecture.roof_plan_reference", spec.roofId);
    const pieces = placement && placement.outline.length <= 64 && (placement.holes?.length ?? 0) <= 16
      && (placement.holes ?? []).every((hole) => hole.length <= 32) ? decomposePolygonConvex(placement.outline) : [];
    const holePieces = pieces.length ? (placement?.holes ?? []).map(decomposePolygonConvex) : [];
    const unreadableOpening = holePieces.some((h, i) => !h.length || holePieces.slice(i + 1).some((other) => intersectPieces(h, other) > AREA_TOL));
    const available = !!pieces.length && !unreadableOpening;
    const rawArea = available && placement ? areaMm2(placement.outline) - holePieces.reduce((sum, h) => sum + intersectPieces(h, pieces), 0) : 0;
    const gross = Number.isFinite(rawArea) && rawArea > 0 ? rawArea : null;
    const insideRoof = (poly: readonly Vec2[]) => coverageOnRoof(poly, pieces, holePieces);
    const reservations = (spec.reserve ?? []).map((r) => {
      const min = readPoint(r.min), max = readPoint(r.max);
      if (!min || !max || min.x >= max.x || min.y >= max.y || (r.purpose !== "access" && r.purpose !== "clearance")) {
        throw new ScriptRunError(`Give reserved zone "${r.id}" a typed non-empty plan rectangle and an access or clearance purpose.`);
      }
      return { id: r.id, purpose: r.purpose, min, max };
    });
    const reserved = gross === null ? null : Math.min(gross, reservedUnion(reservations, insideRoof));
    const installations = (spec.installations ?? []).map((row) => {
      const target = row.identity;
      const unresolved: string[] = [];
      const source = target.kind === "array" ? handoffSource(model, target.source) : null;
      let outline: Vec2[] = [];
      if (target.kind === "equipment") {
        const part = model.elements[target.partId];
        const type = part?.kind === "part" ? model.elements[part.typeId] : undefined;
        if (part?.kind === "part" && type?.kind === "part_type" && part.planned === undefined && part.levelId === placement?.levelId) {
          outline = partFootprint(type, part);
          if (!convexPlan(outline)) outline = [];
        }
        if (!outline.length) unresolved.push("Read a placed equipment part and its type on the selected roof level.");
      } else {
        const points = target.outline.length <= 16 ? target.outline.map(readPoint) : [];
        if (source?.status === "pinned" && points.every((p): p is Vec2 => p !== null) && convexPlan(points)) outline = points;
        if (source?.status !== "pinned") unresolved.push("The array projection needs a matching saved source pin.");
        if (!outline.length) unresolved.push("Provide a bounded simple convex array projection in model plan coordinates.");
      }
      const footprint = outline.length ? areaMm2(outline) : null;
      const outside = footprint === null || gross === null ? null : Math.max(0, footprint - insideRoof(outline));
      const reservedOverlaps = outline.length && gross !== null ? reservations
        .filter((r) => insideRoof(clipPolygonToConvex(outline, corners(r))) > AREA_TOL).map((r) => r.id) : [];
      if (outside !== null && outside > AREA_TOL) unresolved.push("The installation extends beyond the selected roof plan or across a modeled opening.");
      if (reservedOverlaps.length) unresolved.push("The installation overlaps an authored access or clearance reservation.");
      const moduleArea = target.kind === "array" && source?.status === "pinned" ? handoffValue(target.moduleArea, "area", "m2") : undefined;
      if (target.kind === "array" && !((moduleArea?.value ?? 0) > 0)) unresolved.push("Provide the module area separately from the installation footprint.");
      const loadSource = row.loads ? handoffSource(model, row.loads.source) : null;
      const mass = loadSource?.status === "pinned" ? handoffValue(row.loads?.installedMass, "mass", "kg") : undefined;
      const weight = loadSource?.status === "pinned" ? handoffValue(row.loads?.specifiedWeight, "force", "N") : undefined;
      const loadCase = row.loads?.loadCase.trim() || "";
      const installedMass = mass && mass.value > 0 ? mass : null;
      const specifiedWeight = weight && weight.value > 0 ? weight : null;
      if (!loadCase || (!installedMass && !specifiedWeight)) unresolved.push("Provide the source-pinned structural load input and its named condition.");
      return { id: row.id, kind: target.kind, partId: target.kind === "equipment" ? target.partId : null, source,
        outline: display(outline), footprintPlanArea: footprint === null ? null : m2(footprint),
        outsideRoofPlanArea: outside === null ? null : m2(outside), moduleArea: moduleArea && moduleArea.value > 0 ? moduleArea : null,
        reservedOverlaps, loadInput: loadSource ? { source: loadSource, installedMass, specifiedWeight, loadCase } : null, unresolved };
    });
    const unresolved: string[] = [];
    if (gross === null) unresolved.push("Read a supported native roof plan and level before reporting areas.");
    if (!reservations.length) unresolved.push("No access or clearance reservations were supplied. Usable area has not been determined.");
    return {
      schema: "roof-structural-interface/1", snapshot: { modelId: model.modelId, revision: model.revision }, purpose: "plan_coordination_only",
      roof: { id: spec.roofId, levelId: placement?.levelId ?? null, planArea: gross === null ? null : m2(gross),
        reservedPlanArea: reserved === null || !reservations.length ? null : m2(reserved),
        usablePlanArea: gross === null || reserved === null || !reservations.length ? null : m2(gross - reserved) },
      reserve: reservations.map((r) => ({ id: r.id, purpose: r.purpose, outline: display(corners(r)), onRoofPlanArea: gross === null ? null : m2(insideRoof(corners(r))) })),
      installations, unresolved,
    };
  });
}
