// SPDX-License-Identifier: Apache-2.0
import { visitOrder as kernelVisitOrder, VISIT_ORDER_MAX_POINTS, type VisitPoint } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError } from "./context";
import { lengthOptionIn } from "./length-option";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

/** A point to visit: plan x and y, and z when height matters. `id` rides along so the answer can name it. */
export interface VisitOrderPoint {
  readonly x: Measure;
  readonly y: Measure;
  readonly z?: Measure;
  readonly id?: string;
}

/** `routes.visitOrder`: where the route starts, what it visits, and how it ends. */
export interface VisitOrderSpec {
  /** Where it starts, such as the panel. Always first. */
  readonly start: VisitOrderPoint;
  /** The points to visit, each once, at most 500. */
  readonly points: readonly VisitOrderPoint[];
  /** Where an open route must finish. Not with loop. */
  readonly end?: VisitOrderPoint;
  /** Come back to the start after the last point. Default false: an open path. */
  readonly loop?: boolean;
  /** "straight" (default) or "square": the runs along x, y and z added up, as a route square to the axes goes. */
  readonly distance?: "straight" | "square";
}

/** The proposed order. Nothing is drawn or saved. */
export interface VisitOrder {
  /** "exact" (12 points or fewer: the shortest) or "improved" (nearest-first, then 2-opt and Or-opt: shorter, not proved shortest). */
  readonly method: "exact" | "improved";
  /** Indices into `points`, in visiting order. */
  readonly order: readonly number[];
  /** Each point's id in visiting order, or null where the point had none. */
  readonly ids: readonly (string | null)[];
  /** Start to the first point, then between points, then to the end or back to the start. */
  readonly legs: readonly Measure[];
  readonly total: Measure;
  /** Always going on to the closest point next, for comparison. */
  readonly nearestFirstTotal: Measure;
  /** How much shorter than nearest-first (0 or more). */
  readonly saving: Measure;
}

const SPEC_KEYS = knownOptionKeys<VisitOrderSpec>({ start: true, points: true, end: true, loop: true, distance: true });
const POINT_KEYS = knownOptionKeys<VisitOrderPoint>({ x: true, y: true, z: true, id: true });
const WHAT = "routes.visitOrder";

function pointIn(p: VisitOrderPoint, what: string): VisitPoint {
  if (!p || typeof p !== "object" || Array.isArray(p)) throw new ScriptRunError(`${WHAT}: ${what} must be a point { x, y } of lengths, such as { x: units.ft(10), y: units.ft(4) }.`);
  assertKnownOptions(p, POINT_KEYS, `${WHAT} ${what}`);
  if (p.id !== undefined && typeof p.id !== "string") throw new ScriptRunError(`${WHAT}: ${what}.id must be a string.`);
  if (p.x === undefined || p.y === undefined) throw new ScriptRunError(`${WHAT}: ${what} needs x and y.`);
  const mm = (m: Measure, axis: string) => {
    if (typeof m === "number") throw new ScriptRunError(`${WHAT}: ${what}.${axis} must be a length, such as units.mm(${m}).`);
    return lengthOptionIn(m, "mm", `${WHAT} ${what}.${axis}`);
  };
  return { x: mm(p.x, "x"), y: mm(p.y, "y"), ...(p.z !== undefined ? { z: mm(p.z, "z") } : {}) };
}

const length = (valueMm: number): Measure => measure("length", valueMm, "mm");

/**
 * Propose the shortest order to visit points from a start: an open path, an
 * open path to a fixed end, or a loop back to the start. Read-only.
 */
export function visitOrder(spec: VisitOrderSpec): VisitOrder {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptRunError(`${WHAT} needs { start, points }.`);
  assertKnownOptions(spec, SPEC_KEYS, WHAT);
  const list: readonly VisitOrderPoint[] = spec.points;
  if (!Array.isArray(list as unknown)) throw new ScriptRunError(`${WHAT}: points must be a list of points.`);
  if (list.length > VISIT_ORDER_MAX_POINTS) {
    throw new ScriptRunError(`${WHAT}: ${list.length} points is more than the ${VISIT_ORDER_MAX_POINTS} it orders at once (too_many_points). Split them into groups, such as by room or zone.`);
  }
  if (spec.loop !== undefined && typeof spec.loop !== "boolean") throw new ScriptRunError(`${WHAT}: loop must be true or false.`);
  const plan = kernelVisitOrder({
    start: pointIn(spec.start, "start"),
    points: list.map((p, i) => pointIn(p, `points[${i}]`)),
    ...(spec.end !== undefined ? { end: pointIn(spec.end, "end") } : {}),
    ...(spec.loop !== undefined ? { loop: spec.loop } : {}),
    ...(spec.distance !== undefined ? { distance: spec.distance } : {}),
  });
  if (plan.status === "refused") throw new ScriptRunError(`${WHAT}: ${plan.message} (${plan.reason})`);
  return {
    method: plan.method,
    order: plan.order,
    ids: plan.order.map((i) => list[i]?.id ?? null),
    legs: plan.legs.map(length),
    total: length(plan.total),
    nearestFirstTotal: length(plan.nearestFirstTotal),
    saving: length(Math.max(0, plan.nearestFirstTotal - plan.total)),
  };
}

