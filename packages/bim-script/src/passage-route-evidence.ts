import { OPENING_VOID_ROW, elementLevel, hostLineOf, type ElementId, type Level, type ModelState, type Space, type Vec2 } from "@permitzip/bim-kernel";
import { elementShape, pointInPolygon, type Aabb } from "@permitzip/bim-lint";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { onWorkingWithTouched, sliceOf } from "./working";

export interface PassageRouteSpec {
  readonly levelId: string;
  /** In travel order. Each later room must be on the opposite face of the preceding named door's host. */
  readonly roomIds: readonly string[];
  readonly doorIds: readonly string[];
  readonly start: PlanPoint;
  readonly end: PlanPoint;
  /** Explicit intermediate points in travel order, grouped by the exact room containing them. */
  readonly via?: readonly { readonly roomId: string; readonly points: readonly PlanPoint[] }[];
  readonly expected?: { readonly modelId: string; readonly revision: number };
}

export type PassageRouteSection =
  | { readonly kind: "room_sample"; readonly roomId: string; readonly at: PlanPoint; readonly from: PlanPoint; readonly to: PlanPoint; readonly width: Measure }
  | { readonly kind: "modeled_door_cut"; readonly doorId: string; readonly hostId: string; readonly width: Measure };

export type PassageRouteEvidence =
  | { readonly status: "not_checked"; readonly message: string; readonly sourceId?: string }
  | {
      readonly status: "measured";
      readonly scope: "selected_floor_plan_samples_and_modeled_door_cuts";
      readonly snapshot: { readonly modelId: string; readonly revision: number };
      readonly levelId: string;
      /** The checked centerline only, including each crossing between the two door faces. */
      readonly path: readonly PlanPoint[];
      readonly sections: readonly PassageRouteSection[];
      readonly limitingSampledWidth: Measure;
      readonly limitingIndexes: readonly number[];
    };

type BoundedSpace = Space & { readonly bounds: Extract<Space["bounds"], { kind: "bounded" }> };
type Edge = readonly [Vec2, Vec2];
type NotChecked = Extract<PassageRouteEvidence, { status: "not_checked" }>;
const MAX_ROOMS = 8;
const MAX_EDGES = 96;
const MAX_WAYPOINTS_PER_ROOM = 8;
const MAX_OBSTACLES = 256;
const EPS = 0.01; // mm. Reject ambiguous touches rather than snapping a requested route.
const no = (message: string, sourceId?: string): NotChecked => ({ status: "not_checked", message, ...(sourceId ? { sourceId } : {}) });
const plus = (a: Vec2, u: Vec2, t: number): Vec2 => ({ x: a.x + u.x * t, y: a.y + u.y * t });
const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
const length = (a: Vec2): number => Math.hypot(a.x, a.y);
const finite = (a: Vec2): boolean => Number.isFinite(a.x) && Number.isFinite(a.y);
const turn = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x });
const unit = (a: Vec2, len: number): Vec2 => ({ x: a.x / len, y: a.y / len });
const reportPoint = (p: Vec2): PlanPoint => ({ x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") });
const own = <T>(model: Readonly<Record<string, T>>, id: string): T | undefined => Object.hasOwn(model, id) ? model[id] : undefined;
const exact = (id: unknown): id is string => typeof id === "string" && id.length > 0 && id.length <= 160 && id.trim() === id;
function planMm(p: PlanPoint): Vec2 | null {
  if (p?.x?.kind !== "length" || p.y?.kind !== "length") return null;
  const at = { x: measureIn(p.x, "mm"), y: measureIn(p.y, "mm") };
  return finite(at) ? at : null;
}
const ringEdges = (ring: readonly Vec2[]): Edge[] => ring.map((a, i) => [a, ring[(i + 1) % ring.length]!] as const);

function strictInterior(p: Vec2, ring: readonly Vec2[]): boolean {
  if (!pointInPolygon(p.x, p.y, ring)) return false;
  return !ringEdges(ring).some(([a, b]) => {
    const d = sub(b, a), q = sub(p, a), len = length(d);
    if (len <= EPS) return length(q) <= EPS;
    return Math.abs(cross(d, q)) / len <= EPS && dot(d, q) / len >= -EPS && dot(d, q) / len <= len + EPS;
  });
}

/** Intersections of an infinite unit ray with bounded edges, in model mm. */
function rayHits(from: Vec2, dir: Vec2, ring: readonly Vec2[]) {
  const points: { readonly along: number; readonly vertex: boolean }[] = [];
  const collinear: Edge[] = [];
  for (const edge of ringEdges(ring)) {
    const [a, b] = edge, line = sub(b, a), rel = sub(a, from), denominator = cross(dir, line), edgeLen = length(line);
    if (Math.abs(denominator) < EPS) {
      if (Math.abs(cross(rel, dir)) < EPS) collinear.push(edge);
      continue;
    }
    const fraction = cross(rel, dir) / denominator;
    if (fraction * edgeLen < -EPS || fraction * edgeLen > edgeLen + EPS) continue;
    points.push({ along: cross(rel, line) / denominator, vertex: fraction * edgeLen <= EPS || (1 - fraction) * edgeLen <= EPS });
  }
  return { points, collinear };
}

function roomSection(room: BoundedSpace, a: Vec2, b: Vec2): { readonly row: PassageRouteSection; readonly section: Edge } | NotChecked {
  const delta = sub(b, a), len = length(delta);
  if (len <= EPS) return no("A selected room leg has no length.", room.id);
  const dir = unit(delta, len), mid = plus(a, dir, len / 2), ring = room.bounds.outline;
  const along = rayHits(a, dir, ring);
  if (!strictInterior(mid, ring) || along.points.some((p) => p.along > EPS && p.along < len - EPS) || along.collinear.some(([x, y]) => {
    const s = dot(sub(x, a), dir), t = dot(sub(y, a), dir);
    return Math.max(s, t) > EPS && Math.min(s, t) < len - EPS;
  })) return no("The straight leg leaves or touches the room boundary between its selected ends.", room.id);
  const normal = turn(dir), across = rayHits(mid, normal, ring);
  const left = across.points.filter((p) => p.along < -EPS).sort((x, y) => y.along - x.along)[0];
  const right = across.points.filter((p) => p.along > EPS).sort((x, y) => x.along - y.along)[0];
  if (!left || !right || left.vertex || right.vertex || across.collinear.length) {
    return no("A perpendicular room sample meets a corner or does not resolve to two clear outline edges.", room.id);
  }
  const from = plus(mid, normal, left.along), to = plus(mid, normal, right.along);
  return { section: [from, to], row: { kind: "room_sample", roomId: room.id, at: reportPoint(mid), from: reportPoint(from),
    to: reportPoint(to), width: measure("length", right.along - left.along, "mm") } };
}

function doorway(model: ModelState, level: Level, id: string, a: BoundedSpace, b: BoundedSpace):
  { readonly across: Edge; readonly row: PassageRouteSection } | NotChecked {
  const el = own(model.elements, id);
  if (el?.kind !== "opening" || el.openingType !== "door") return no("Read the exact native door between the two rooms.", id);
  const host = own(model.elements, el.hostId);
  if (host?.kind !== "wall" || host.placement?.kind !== "line" || host.placement.levelId !== level.id || host.bodyProfile ||
      host.placement.baseSurface || host.placement.startOffsetMm !== 0 || host.placement.endOffsetMm !== 0) {
    return no("The door needs a saved native wall on this level with a flat base on the floor plane.", id);
  }
  const line = hostLineOf(host, model.elements), profile = OPENING_VOID_ROW.voidOf(el, host, model.elements)?.profile;
  if (!line || profile?.length !== 4 || profile.some((p) => !finite(p))) return no("The door's modeled cut could not be read.", id);
  const d = sub(line.end, line.start), len = length(d), half = line.widthMm / 2;
  const [lo, hi, top] = profile as readonly [Vec2, Vec2, Vec2, Vec2];
  if (!Number.isFinite(len) || !Number.isFinite(half) || half <= EPS || !Number.isFinite(host.height) ||
      lo.x < 0 || hi.x > len || hi.x <= lo.x || lo.y !== 0 || hi.y !== 0 || top.y <= 0 || top.y > host.height + EPS) {
    return no("The native cut does not form a supported opening at the floor plane.", id);
  }
  const dir = unit(d, len), normal = turn(dir), station = (lo.x + hi.x) / 2;
  const face = (room: BoundedSpace) => {
    const hits = room.bounds.boundary.flatMap((ref) => {
      if (ref.elementId !== host.id) return [];
      const p = sub(ref.start, line.start), q = sub(ref.end, line.start), s = dot(p, normal), t = dot(q, normal);
      const u = dot(p, dir), v = dot(q, dir);
      if (Math.abs(s - t) > EPS || Math.abs(Math.abs(s) - half) > EPS || Math.min(u, v) > lo.x + EPS || Math.max(u, v) < hi.x - EPS) return [];
      const offset = (s + t) / 2;
      return [{ offset, point: plus(plus(line.start, dir, station), normal, offset) }];
    });
    return hits.length === 1 ? hits[0]! : null;
  };
  const first = face(a), second = face(b);
  if (!first || !second || first.offset * second.offset >= 0) return no("The selected rooms do not bound this door cut on opposite faces of the same wall.", id);
  return { across: [first.point, second.point], row: { kind: "modeled_door_cut", doorId: id, hostId: host.id,
    width: measure("length", hi.x - lo.x, "mm") } };
}

/** Does the exact segment meet a plan box? Broad candidates withhold the result. */
function segmentMeetsBox([a, b]: Edge, box: Aabb): boolean {
  let enter = 0, leave = 1;
  for (const dim of ["x", "y"] as const) {
    const delta = b[dim] - a[dim], lo = box.min[dim] - EPS, hi = box.max[dim] + EPS;
    if (Math.abs(delta) <= EPS) {
      if (a[dim] < lo || a[dim] > hi) return false;
      continue;
    }
    const x = (lo - a[dim]) / delta, y = (hi - a[dim]) / delta;
    enter = Math.max(enter, Math.min(x, y));
    leave = Math.min(leave, Math.max(x, y));
    if (enter > leave) return false;
  }
  return true;
}

function obstacles(model: ModelState, level: Level, rooms: readonly BoundedSpace[], segments: readonly Edge[]): NotChecked | null {
  const boundaries = new Set<ElementId>(rooms.flatMap((r) => r.bounds.boundary.map((e) => e.elementId)));
  const levels = new Map(Object.values(model.elements).flatMap((el) => el.kind === "level" ? [[el.name, el.elevationMm] as const] : []));
  let checked = 0;
  for (const el of Object.values(model.elements)) {
    if ((el.kind !== "part" && el.kind !== "column" && el.kind !== "wall" && el.kind !== "component") || boundaries.has(el.id) ||
        (el.kind === "part" && el.planned)) continue;
    const actualLevel = elementLevel(model.elements, el);
    if (!actualLevel && (el.partition?.level === undefined || el.partition.level === level.name)) {
      return no("A potentially obstructing record has no readable level.", el.id);
    }
    if (!actualLevel) continue;
    if (++checked > MAX_OBSTACLES) return no("Too many potential model obstructions for one checked passage.");
    const shape = elementShape(model.elements, el, (name) => levels.get(name) ?? null);
    if (!shape) {
      if (actualLevel.id === level.id) return no("A potentially obstructing record has no readable footprint on this level.", el.id);
      continue;
    }
    const box = shape.box;
    if (shape.layer !== undefined || ![box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z].every(Number.isFinite) ||
        box.min.x > box.max.x || box.min.y > box.max.y || box.min.z > box.max.z) {
      return no("A potentially obstructing record has unreadable model geometry.", el.id);
    }
    if (box.min.z <= level.elevationMm + EPS && box.max.z > level.elevationMm + EPS && segments.some((leg) => segmentMeetsBox(leg, box))) {
      return no("A model obstruction's footprint meets the route or a measured section at the floor plane. No unobstructed width was checked.", el.id);
    }
  }
  return null;
}

/** Trusted host helper: supply the complete, already authorized saved snapshot, never a selected record slice. */
export function readNativePassageEvidence(model: ModelState, spec: PassageRouteSpec): PassageRouteEvidence {
  if (spec.expected && (model.modelId !== spec.expected.modelId || model.revision !== spec.expected.revision)) return no("The saved model or revision changed. Select the passage again.");
  if (!Array.isArray(spec.roomIds) || !Array.isArray(spec.doorIds) || spec.roomIds.length < 2 || spec.roomIds.length > MAX_ROOMS ||
      spec.doorIds.length !== spec.roomIds.length - 1 || !exact(spec.levelId) || [...spec.roomIds, ...spec.doorIds].some((id) => !exact(id)) ||
      new Set([...spec.roomIds, ...spec.doorIds]).size !== spec.roomIds.length + spec.doorIds.length) {
    return no(`Choose two to ${MAX_ROOMS} distinct exact room IDs and a distinct door between each adjacent pair.`);
  }
  const level = own(model.elements, spec.levelId);
  if (level?.kind !== "level" || !Number.isFinite(level.elevationMm)) return no("Read the native level by its exact ID.", spec.levelId);
  const rooms: BoundedSpace[] = [];
  for (const id of spec.roomIds) {
    const s = own(model.elements, id);
    if (s?.kind !== "space" || s.bounds.kind !== "bounded" || s.bounds.open || s.bounds.levelId !== level.id || s.levelId !== level.id ||
        s.bounds.outline.length < 3 || s.bounds.outline.length > MAX_EDGES || s.bounds.outline.some((p) => !finite(p)) ||
        s.bounds.boundary.length !== s.bounds.outline.length ||
        s.bounds.boundary.some((b) => !finite(b.start) || !finite(b.end) || model.elements[b.elementId]?.kind !== "wall")) {
      return no("Read the selected room's complete closed native wall boundary on this level.", id);
    }
    rooms.push(s as BoundedSpace);
  }
  const start = planMm(spec.start), end = planMm(spec.end);
  if (!start || !end || !strictInterior(start, rooms[0]!.bounds.outline) || !strictInterior(end, rooms.at(-1)!.bounds.outline)) {
    return no("Supply authored start and end points strictly inside the first and last selected rooms.");
  }
  const waypoints = new Map<string, Vec2[]>();
  if (spec.via !== undefined) {
    if (!Array.isArray(spec.via) || spec.via.length > rooms.length) return no("Choose at most one waypoint list per selected room.");
    for (const entry of spec.via as NonNullable<PassageRouteSpec["via"]>) {
      const room = rooms.find(({ id }) => id === entry?.roomId);
      if (!room || waypoints.has(room.id) || !Array.isArray(entry.points) || entry.points.length < 1 ||
          entry.points.length > MAX_WAYPOINTS_PER_ROOM) {
        return no(`Choose one list of one to ${MAX_WAYPOINTS_PER_ROOM} intermediate points for each selected room with turns.`, entry?.roomId);
      }
      const points: Vec2[] = [];
      for (const candidate of entry.points) {
        const point = planMm(candidate);
        if (!point || !strictInterior(point, room.bounds.outline)) {
          return no("Each intermediate point must be strictly inside its selected room.", room.id);
        }
        points.push(point);
      }
      waypoints.set(room.id, points);
    }
  }
  let from = start;
  const path = [start];
  const sections: PassageRouteSection[] = [], segments: Edge[] = [];
  for (const [i, room] of rooms.entries()) {
    const doorId = spec.doorIds[i];
    const door = doorId === undefined ? null : doorway(model, level, doorId, room, rooms[i + 1]!);
    if (door && "status" in door) return door;
    for (const to of [...(waypoints.get(room.id) ?? []), door?.across[0] ?? end]) {
      const section = roomSection(room, from, to);
      if ("status" in section) return section;
      path.push(to);
      sections.push(section.row);
      segments.push([from, to], section.section);
      from = to;
    }
    if (door) {
      sections.push(door.row);
      segments.push(door.across);
      from = door.across[1];
      path.push(from);
    }
  }
  const obstruction = obstacles(model, level, rooms, segments);
  if (obstruction) return obstruction;
  const min = Math.min(...sections.map((s) => s.width.value));
  return { status: "measured", scope: "selected_floor_plan_samples_and_modeled_door_cuts",
    snapshot: { modelId: model.modelId, revision: model.revision }, levelId: level.id,
    path: path.map(reportPoint), sections, limitingSampledWidth: { kind: "length", value: min },
    limitingIndexes: sections.flatMap((s, i) => Math.abs(s.width.value - min) <= EPS / 1000 ? [i] : []) };
}

/** Read the selected saved native passage. Do not search another route or claim code clearance. */
export function passageRouteEvidence(ctx: ScriptContext, spec: PassageRouteSpec): PassageRouteEvidence {
  if (sliceOf(ctx)?.complete !== true) return no("Read the complete saved model before checking a passage. Obstructions and wall or room records may be unread.");
  return onWorkingWithTouched(ctx, "building.passageRouteEvidence", (model, touched) => touched.length
    ? no("Review the saved passage before staging any other edits in the script.") : readNativePassageEvidence(model, spec));
}
