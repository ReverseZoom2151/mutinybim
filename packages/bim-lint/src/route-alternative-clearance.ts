// SPDX-License-Identifier: Apache-2.0
import { activeClassRegistry, classSolidsOf, elementSolid, fittingBody, kindNatureOf, kindRowOf, resolveGeometry, routingNeighbours, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { loftConvex, measurePair, type Convex } from "./geometry/convex";

type Coverage = "native_polyhedra" | "missing" | "unknown_geometry" | "reference_only" | "not_an_obstacle";
export interface RouteClearanceCoverage {
  readonly id: string;
  readonly version: number | null;
  readonly kind: string | null;
  readonly coverage: Coverage;
}
interface Evidence {
  readonly row: RouteClearanceCoverage;
  readonly pieces: readonly Convex[];
  readonly element?: BimElement;
}
export interface RouteClearanceFinding {
  readonly route: string;
  readonly other: string;
  readonly kind: "overlap" | "insufficient_gap" | "self_overlap";
  readonly distance: Measure;
}

const live = (element: BimElement | undefined): element is BimElement => !!element && (!("deleted" in element) || !element.deleted);
const finite = (point: { readonly x: number; readonly y: number; readonly z: number }) =>
  Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);

function routeBody(model: ModelState, el: BimElement): boolean {
  if (el.kind !== "run_segment" && el.kind !== "run_fitting") return false;
  if (el.domain !== "profile" || el.insulation || model.elements[el.levelId]?.kind !== "level") return false;
  if (el.kind === "run_segment") return el.size.shape === "rect" && !el.flex && Math.abs(el.start.z - el.end.z) < 0.001;
  if (el.fittingType !== "elbow" || el.angleDeg !== 90 || el.ports.length !== 2 ||
    el.ports.some((p) => p.size.shape !== "rect" || Math.abs(p.direction.z) > 0.001)) return false;
  const body = fittingBody(model.elements, el);
  return body.family?.geometry === "mitred_elbow" && body.tubes.length > 0 && body.plates.length === 0;
}

function obstacleBody(model: ModelState, el: BimElement, piercedWalls: ReadonlySet<string>) {
  if (el.kind === "wall") {
    const level = el.placement?.kind === "line" ? model.elements[el.placement.levelId] : undefined;
    return level?.kind === "level" && el.height > 0 && !el.bodyProfile && !piercedWalls.has(el.id);
  }
  if (el.kind === "part") {
    if (el.host || el.planeId || el.mount || el.curbMm || el.intakes || el.planned !== undefined ||
        model.elements[el.levelId]?.kind !== "level") return false;
    const t = model.elements[el.typeId];
    if (t?.kind !== "part_type" || t.definition.model) return false;
    const primitives = resolveGeometry(t.definition, el.values);
    return primitives.length === 1 && primitives[0]?.kind === "box";
  }
  return routeBody(model, el);
}

function evidence(model: ModelState, id: string, type: "route" | "obstacle", piercedWalls: ReadonlySet<string>): Evidence {
  const el = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
  if (!live(el)) return { row: { id, version: null, kind: null, coverage: "missing" }, pieces: [] };
  const row = { id, version: el.version, kind: el.kind };
  if (el.kind === "drawing_underlay") return { row: { ...row, coverage: "reference_only" }, pieces: [], element: el };
  const registered = kindRowOf(el.kind);
  if (registered && kindNatureOf(registered) !== "physical") return { row: { ...row, coverage: "not_an_obstacle" }, pieces: [], element: el };
  try {
    const exact = type === "route" ? routeBody(model, el) : obstacleBody(model, el, piercedWalls);
    if (exact) {
      // Do not assume a part with a contributed class body is a single box.
      if (el.kind === "part" && classSolidsOf(el, { elements: model.elements, floorMm: 0 }, activeClassRegistry())) {
        return { row: { ...row, coverage: "unknown_geometry" }, pieces: [], element: el };
      }
      const level = el.kind === "wall" && el.placement?.kind === "line" ? model.elements[el.placement.levelId] : undefined;
      const body = elementSolid(model, el, level?.kind === "level" ? level.elevationMm : 0);
      if (body && !body.mesh && body.pieces.length && body.pieces.every((p) => !p.smooth && p.r0.length === 4 &&
        p.r1.length === 4 && p.r0.every(finite) && p.r1.every(finite))) {
        return { row: { ...row, coverage: "native_polyhedra" }, pieces: body.pieces.map((p) => loftConvex(p.r0, p.r1)), element: el };
      }
    }
  } catch {
    // Missing or unreadable geometry is not made into a clearance pass.
  }
  return { row: { ...row, coverage: "unknown_geometry" }, pieces: [], element: el };
}

/** Reuse the native convex overlap/distance engine. No federation sidecar or global pass is implied. */
export function routeAlternativeClearance(
  model: ModelState, members: readonly string[], obstacleIds: readonly string[], minimum: Measure,
) {
  const minimumMm = minimum.kind === "length" ? measureIn(minimum, "mm") : NaN;
  if (!members.length || members.length > 50 || !obstacleIds.length || obstacleIds.length > 40 ||
      !Number.isFinite(minimumMm) || minimumMm < 0 || minimumMm > 10000) throw new Error("Review at most 50 route pieces and 40 obstructions at a clearance from 0 to 10,000 mm.");
  const piercedWalls = new Set(Object.values(model.elements).flatMap((el) => live(el) && el.kind === "opening" ? [el.hostId] : []));
  const route = members.map((id) => evidence(model, id, "route", piercedWalls));
  const obstacles = obstacleIds.map((id) => evidence(model, id, "obstacle", piercedWalls));
  const findings: RouteClearanceFinding[] = [];
  let checkedPairs = 0;
  const compare = (a: Evidence, b: Evidence, isSelf: boolean) => {
    if (a.row.coverage !== "native_polyhedra" || b.row.coverage !== "native_polyhedra") return;
    checkedPairs++;
    const pair = measurePair(a.pieces, b.pieces, isSelf ? 0 : minimumMm + 0.001);
    if (pair.kind === "overlap") {
      findings.push({ kind: isSelf ? "self_overlap" : "overlap", route: a.row.id, other: b.row.id, distance: measure("length", pair.depthMm, "mm") });
    } else if (!isSelf && pair.gapMm < minimumMm) {
      findings.push({ kind: "insufficient_gap", route: a.row.id, other: b.row.id, distance: measure("length", pair.gapMm, "mm") });
    }
  };
  for (const piece of route) for (const obstacle of obstacles) compare(piece, obstacle, false);
  for (const [i, a] of route.entries()) {
    if (!a.element) continue;
    const links = new Set<string>(routingNeighbours(a.element));
    for (const b of route.slice(i + 1)) if (!links.has(b.row.id)) compare(a, b, true);
  }
  const coverage = [...route, ...obstacles].map(({ row }) => row);
  const misses = coverage.filter((row) => row.coverage !== "native_polyhedra");
  return { status: findings.length ? "blocked" as const : misses.length ? "unknown" as const : "verified_for_selection" as const,
    checkedPairs, coverage, findings: findings.slice(0, 40), omittedFindings: Math.max(0, findings.length - 40) };
}
