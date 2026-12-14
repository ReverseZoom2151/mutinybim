import { levelsByHeight, slabCutKinds, slabMaterialProblem, signedPolygonArea, type Level, type ModelState, type RunPoint, type Vec2 } from "@permitzip/bim-kernel";
import { sliceHoldsAll } from "./slice";
import type { ScriptContext } from "./context";
import { onWorkingWithTouched, sliceOf } from "./working";

export interface PipeSlabCrossingSpec {
  /** Exact source copy and saved revision. */
  readonly modelId: string;
  readonly revision: number;
  /** Exact native records. A fitting, a linked object or a name cannot substitute for either. */
  readonly pipeId: string;
  readonly slabId: string;
}

const EDGE_MM = 0.001;
const NO_CERTIFICATION = ["pipe_body_and_insulation", "fitting_geometry", "prescribed_clearance", "sleeve_and_firestop", "permission_to_cut"] as const;

type EdgeDistances = (point: Vec2) => readonly number[];

function convexFootprint(ring: readonly Vec2[]): EdgeDistances | null {
  if (ring.length < 3 || ring.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return null;
  const dirs = ring.map((p, i) => {
    const next = ring[(i + 1) % ring.length]!;
    const dx = next.x - p.x, dy = next.y - p.y, length = Math.hypot(dx, dy);
    return { x: dx / length, y: dy / length, length };
  });
  const side = Math.sign(signedPolygonArea(ring));
  if (!side || dirs.some((dir, i) => {
    const next = dirs[(i + 1) % dirs.length]!;
    return dir.length <= EDGE_MM || side * (dir.x * next.y - dir.y * next.x) < 0;
  })) return null;

  return (point) => dirs.map((v, i) => {
    const p = ring[i]!;
    return side * (v.x * (point.y - p.y) - v.y * (point.x - p.x));
  });
}

/** Classification of the entire face-to-face axis against a convex checked ring. */
function faceSpan(a: Vec2, b: Vec2, dist: EdgeDistances): "interior" | "outside" | "edge_or_mixed" {
  const d0 = dist(a), d1 = dist(b);
  if (d0.every((d) => d > EDGE_MM) && d1.every((d) => d > EDGE_MM)) return "interior";
  // Clip against every inward half-plane, expanded by 1 um so exact touches stay unresolved.
  let lo = 0, hi = 1;
  for (let i = 0; i < d0.length; i++) {
    const start = d0[i]! + EDGE_MM, end = d1[i]! + EDGE_MM;
    if (start < 0 && end < 0) return "outside";
    if (start < 0) lo = Math.max(lo, start / (start - end));
    if (end < 0) hi = Math.min(hi, start / (start - end));
    if (lo > hi) return "outside";
  }
  return "edge_or_mixed";
}

function isLevel(el: unknown): el is Level {
  return typeof el === "object" && el !== null && "kind" in el && el.kind === "level";
}

function selectedGeometry(model: ModelState, spec: PipeSlabCrossingSpec) {
  const refused = (reason: string) => ({ status: "unavailable" as const, reason });
  if (model.modelId !== spec.modelId || model.revision !== spec.revision) return refused("This is not the selected saved model copy and revision.");
  const slab = model.elements[spec.slabId];
  const pipe = model.elements[spec.pipeId];
  if (slab?.kind !== "slab") return refused("Read the exact native slab. Linked or missing slabs are not replaced.");
  if (slab.classId && slab.classId !== "arch.slab" && slab.classId !== "struct.floor_deck") return refused("A custom slab class may use another body shape and is not reviewed here.");
  if (pipe?.kind !== "run_segment" || pipe.domain !== "pipe" || pipe.size.shape !== "pipe" || pipe.flex) {
    return refused("Read one straight native pipe segment by its ID. Fittings and linked runs are not measured.");
  }
  const elevationSource = pipe.levelId;
  const pipeLevel = model.elements[elevationSource];
  const placement = slab.placement;
  if (placement && (placement.kind !== "area" || placement.offsetMm !== 0 || placement.slope || placement.vertical !== "top")) {
    return refused("The slab must be a flat top-at-level extrusion. Slopes, vertical justification and offsets are not inferred.");
  }
  const slabLevel = placement?.kind === "area" ? model.elements[placement.levelId] : undefined;
  const named = placement || !slab.partition?.level ? [] : levelsByHeight(model).filter((l) => l.name === slab.partition?.level);
  const hostLevel = slabLevel ?? (named.length === 1 ? named[0] : undefined);
  if (!isLevel(pipeLevel) || !isLevel(hostLevel)) return refused("Read both exact source levels. No elevation is guessed.");
  const problem = slabMaterialProblem(model.elements, slab);
  if (problem) return refused(problem);
  const host = convexFootprint(slab.outline);
  const holes = (placement?.kind === "area" ? placement.holes ?? [] : []).map(convexFootprint);
  if (!host || !Number.isFinite(slab.thickness) || slab.thickness <= EDGE_MM || holes.some(h => !h)) {
    return refused("Review needs a flat convex slab with convex through-openings.");
  }

  const world = (p: RunPoint) => ({ x: p.x, y: p.y, z: p.z + pipeLevel.elevationMm });
  const start = world(pipe.start), end = world(pipe.end);
  const bottom = hostLevel.elevationMm - slab.thickness, top = hostLevel.elevationMm;
  if (![start.x, start.y, start.z, end.x, end.y, end.z, top, bottom].every(Number.isFinite)) {
    return refused("The saved axis or host elevations could not be read.");
  }
  const evidence = {
    basis: "authored_centerline_only" as const, modelId: model.modelId, revision: model.revision,
    slab: { id: slab.id, version: slab.version, levelId: hostLevel.id, levelVersion: hostLevel.version },
    pipe: { id: pipe.id, version: pipe.version, levelId: pipeLevel.id, levelVersion: pipeLevel.version, systemId: pipe.systemId,
      startLink: pipe.links.start ?? null, endLink: pipe.links.end ?? null },
    notEvaluated: NO_CERTIFICATION,
  };
  if (Math.max(start.z, end.z) < bottom - EDGE_MM || Math.min(start.z, end.z) > top + EDGE_MM) {
    return { status: "outside_slab_elevation" as const, ...evidence };
  }
  if (Math.min(start.z, end.z) > bottom || Math.max(start.z, end.z) < top || Math.abs(end.z - start.z) <= EDGE_MM) {
    return { status: "partial_or_parallel_axis" as const, ...evidence };
  }
  const atFace = (z: number) => {
    const t = (z - start.z) / (end.z - start.z);
    return { x: start.x + t * (end.x - start.x), y: start.y + t * (end.y - start.y), z };
  };
  const lowerFaceMm = atFace(bottom), upperFaceMm = atFace(top);
  const inSlab = faceSpan(lowerFaceMm, upperFaceMm, host);
  const spans = holes.map(hole => faceSpan(lowerFaceMm, upperFaceMm, hole!));
  const inHole = spans.includes("edge_or_mixed") ? "edge_or_mixed" : spans.includes("interior") ? "interior" : "outside";
  const status = inSlab === "outside" ? "outside_slab_footprint" : inSlab !== "interior" ? "slab_edge_or_side" :
    inHole === "outside" ? "axis_through_slab_material" : inHole === "interior" ? "axis_through_modeled_opening" : "opening_edge_or_mixed";
  return { status, ...evidence, lowerFaceMm, upperFaceMm };
}

/** Evidence only. A clear centreline does not mean the pipe body fits or that anyone may cut the slab. */
export function reviewPipeSlabCrossing(ctx: ScriptContext, spec: PipeSlabCrossingSpec) {
  const unavailable = (reason: string) => ({ status: "unavailable" as const, reason });
  const slice = sliceOf(ctx);
  if (slice && !slabCutKinds().every(kind => sliceHoldsAll(slice, kind))) return unavailable("Read all registered slab cutter kinds before checking material.");
  if (!slice || !sliceHoldsAll(slice, "level")) return unavailable("Read the exact saved levels before reviewing a pipe crossing.");
  return onWorkingWithTouched(ctx, "checks.reviewPipeSlabCrossing", (model, touched) => touched.length ?
    unavailable("Review the crossing before editing, or open the next saved revision in another run.") : selectedGeometry(model, spec));
}
