import { measure, type Measure } from "@permitzip/bim-units";
import { areaHolesProblem, areaOutlineProblem } from "../placement/area-holes";
import { areaOf } from "../placement/geometric-math";
import type { BimElement, Level, Vec2 } from "../types";
import { boxOf, type Box } from "./space-geometry";

const MAX_ROOMS = 64;
const MAX_VERTICES = 512;
const MAX_REGIONS_PER_KIND = 64;
const area = (mm2: number): Measure => measure("area", mm2, "mm2");
const point = (x: number, y: number) => ({ x: measure("length", x, "mm"), y: measure("length", y, "mm") });

export interface FloorRoomCoverageExclusion {
  readonly roomId: string;
  readonly code: "missing" | "unsupported" | "open" | "other_level" | "outside";
  readonly reason: string;
}

export interface FloorRoomCoverageRegion {
  readonly min: { readonly x: Measure; readonly y: Measure };
  readonly max: { readonly x: Measure; readonly y: Measure };
  readonly area: Measure;
  readonly roomIds: readonly string[];
}

export interface FloorRoomCoverageAreas {
  readonly area: Measure;
  /** Exact number of sweep rectangles, even if only some fit in the report. */
  readonly regionCount: number;
  readonly regions: readonly FloorRoomCoverageRegion[];
}

export type FloorRoomCoverage =
  | { readonly status: "not_checked"; readonly slabId: string; readonly reason: string; readonly excluded: readonly FloorRoomCoverageExclusion[] }
  | {
      readonly status: "checked";
      readonly scope: "supplied_rooms_only";
      readonly slabId: string;
      readonly levelId: string;
      readonly checkedRoomIds: readonly string[];
      readonly excluded: readonly FloorRoomCoverageExclusion[];
      readonly floorArea: Measure;
      readonly coveredArea: Measure;
      readonly unclaimed: FloorRoomCoverageAreas;
      readonly overlap: FloorRoomCoverageAreas;
    };

/** No snapping: any diagonal, including one almost parallel to an axis, is out of this proof. */
function orthogonalRing(outline: readonly Vec2[]): readonly Vec2[] | undefined {
  const first = outline[0], last = outline[outline.length - 1];
  if (!first || !last) return;
  const ring = first.x === last.x && first.y === last.y ? outline.slice(0, -1) : outline;
  if (ring.length < 4 || !ring.every((p, i) => {
    const next = ring[(i + 1) % ring.length]!;
    return Number.isFinite(p.x) && Number.isFinite(p.y) && ((p.x === next.x) !== (p.y === next.y));
  })) return;
  return ring;
}

/** Use the native area checks close to their origin to avoid unrelated eastings spoiling small areas. */
function nearOrigin(ring: readonly Vec2[], origin = ring[0]!): Vec2[] {
  return ring.map((p) => ({ x: p.x - origin.x, y: p.y - origin.y }));
}

function intersects(a: Box, b: Box): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
}

interface StripEdge { readonly minX: number; readonly maxX: number; readonly y: number; readonly roomId?: string }

function stripEdges(ring: readonly Vec2[], roomId?: string): StripEdge[] {
  return ring.flatMap((p, i) => {
    const q = ring[(i + 1) % ring.length]!;
    return p.y === q.y ? [{ minX: Math.min(p.x, q.x), maxX: Math.max(p.x, q.x), y: p.y, ...(roomId === undefined ? {} : { roomId }) }] : [];
  });
}

/**
 * The rectangle sweep from the first report, now split at every ring corner.
 * Across an open x band its horizontal edges give every y crossing exactly,
 * including exits and re-entries at concave corners. Native validation makes
 * the slab holes disjoint interior rings, so their crossings toggle the same
 * solid flag. One room toggles its own flag and overlapping claims count once.
 */
function regionsOf(floor: Box, edges: readonly StripEdge[]) {
  const xs = [...new Set([floor.minX, floor.maxX, ...edges.flatMap((e) => [e.minX, e.maxX])])]
    .filter((x) => floor.minX <= x && x <= floor.maxX).sort((a, b) => a - b);
  const unclaimed: FloorRoomCoverageRegion[] = [], overlap: FloorRoomCoverageRegion[] = [];
  const checked = new Set<string>();
  let unclaimedMm2 = 0, overlapMm2 = 0, coveredMm2 = 0, unclaimedCount = 0, overlapCount = 0;
  for (let i = 1; i < xs.length; i++) {
    const x0 = xs[i - 1]!, x1 = xs[i]!;
    const events = edges.filter((e) => e.minX <= x0 && x1 <= e.maxX).sort((a, b) => a.y - b.y);
    const active = new Set<string>();
    let slabSolid = false;
    let at = 0;
    while (at < events.length) {
      const y0 = events[at]!.y;
      while (events[at]?.y === y0) {
        const { roomId } = events[at++]!;
        if (roomId === undefined) slabSolid = !slabSolid;
        else if (!active.delete(roomId)) active.add(roomId);
      }
      const y1 = events[at]?.y;
      if (y1 === undefined || !slabSolid) continue;
      const mm2 = (x1 - x0) * (y1 - y0);
      if (!(mm2 > 0) || !Number.isFinite(mm2)) return undefined;
      if (active.size === 0) {
        unclaimedCount++;
        unclaimedMm2 += mm2;
        if (unclaimed.length < MAX_REGIONS_PER_KIND) {
          unclaimed.push({ min: point(x0, y0), max: point(x1, y1), area: area(mm2), roomIds: [] });
        }
      } else {
        for (const id of active) checked.add(id);
        coveredMm2 += mm2;
        if (active.size > 1) {
          overlapCount++;
          overlapMm2 += mm2;
          if (overlap.length < MAX_REGIONS_PER_KIND) {
            overlap.push({ min: point(x0, y0), max: point(x1, y1), area: area(mm2), roomIds: [...active].sort() });
          }
        }
      }
    }
    if (slabSolid || active.size) return undefined;
  }
  if (!Number.isFinite(unclaimedMm2 + coveredMm2)) return undefined;
  return { checked, coveredMm2, unclaimedMm2, overlapMm2, unclaimedCount, overlapCount, unclaimed, overlap };
}

/**
 * Plan evidence for a flat slab with axis-aligned edges and explicitly named rooms.
 * The supplied lookup can be a model slice. Never search for other rooms.
 * A missing or unreadable room makes the answer unknown, not zero. Areas are
 * union areas within the slab's solid footprint, not per-pair sums, and do not imply a clash.
 */
export function floorRoomCoverage(find: (id: string) => BimElement | undefined, slabId: string, roomIds: readonly string[], levels: readonly Level[]): FloorRoomCoverage {
  const excluded: FloorRoomCoverageExclusion[] = [];
  const notChecked = (reason: string): FloorRoomCoverage => ({ status: "not_checked", slabId, reason, excluded });
  const slab = find(slabId);
  if (!slab) return notChecked("The slab is not in this read. Add its ID to the script's reads.");
  if (slab.kind !== "slab") return notChecked("Choose one slab to check.");
  if (slab.placement && slab.placement.kind !== "area") return notChecked("The slab's placement is not a plan area.");
  const placement = slab.placement?.kind === "area" ? slab.placement : undefined;
  // Legacy room records name their level, while a slab or space stores
  // an ID. Only a unique exact name is evidence of that ID. Don't apply view
  // matching heuristics, which can deliberately conflate different levels.
  const levelIdsByName = new Map<string, string | undefined>();
  const levelIds = new Set<string>();
  for (const level of levels) {
    levelIds.add(level.id);
    levelIdsByName.set(level.name, levelIdsByName.has(level.name) ? undefined : level.id);
  }
  const levelId = placement?.levelId ?? levelIdsByName.get(slab.partition?.level ?? "");
  if (!levelId || !levelIds.has(levelId)) return notChecked("This slab does not have a known level.");
  if (placement?.slope) return notChecked("Only flat slabs can be checked in plan.");
  if (roomIds.length === 0 || roomIds.length > MAX_ROOMS) return notChecked(`Supply 1 to ${MAX_ROOMS} explicitly named rooms or spaces.`);
  const tooManyVertices = () => notChecked(`Read no more than ${MAX_VERTICES} slab, hole and room corners together.`);
  const rawFloor = placement?.outline ?? slab.outline;
  const rawHoles = placement?.holes ?? [];
  let vertices = rawFloor.length + rawHoles.reduce((n, ring) => n + ring.length, 0);
  if (vertices > MAX_VERTICES) return tooManyVertices();
  const floorOutline = orthogonalRing(rawFloor);
  if (!floorOutline) return notChecked("The slab needs a simple outline with every edge on an X or Y axis.");
  const holes: (readonly Vec2[])[] = [];
  for (const rawHole of rawHoles) {
    const hole = orthogonalRing(rawHole);
    if (!hole) return notChecked("Every slab opening needs a simple outline with its edges on X or Y axes.");
    holes.push(hole);
  }
  const localOutline = nearOrigin(floorOutline);
  const localHoles = holes.map((ring) => nearOrigin(ring, floorOutline[0]!));
  const floorProblem = holes.length ? areaHolesProblem(localOutline, localHoles) : areaOutlineProblem(localOutline);
  if (floorProblem) return notChecked(`The slab plan could not be checked: ${floorProblem}.`);
  const { planAreaMm2 } = areaOf({ outline: localOutline, holes: localHoles });
  if (!(planAreaMm2 > 0) || !Number.isFinite(planAreaMm2)) return notChecked("The slab does not have a readable positive net plan area.");
  const floorBox = boxOf(floorOutline);
  const edges = [floorOutline, ...holes].flatMap((ring) => stripEdges(ring));

  const candidates: string[] = [];
  const skip = (roomId: string, code: FloorRoomCoverageExclusion["code"], reason: string) => excluded.push({ roomId, code, reason });
  for (const id of [...new Set(roomIds)].sort()) {
    const room = find(id);
    if (!room) {
      skip(id, "missing", "This room is not in the read. Add its ID to the script's reads.");
      continue;
    }
    if (room.kind !== "room" && room.kind !== "space") {
      skip(id, "unsupported", "This record is not a room or space.");
      continue;
    }
    const bounds = room.kind === "space" ? room.bounds : undefined;
    const roomPlacement = room.kind === "room" && room.placement?.kind === "area" ? room.placement : undefined;
    const roomLevel = room.kind === "room" ? roomPlacement?.levelId ?? levelIdsByName.get(room.partition?.level ?? "") : room.levelId;
    if (!roomLevel || !levelIds.has(roomLevel) || (bounds?.kind === "bounded" && bounds.levelId !== roomLevel)) {
      skip(id, "unsupported", "This room's level is missing or ambiguous. Read the model's levels and check the room's level.");
      continue;
    }
    if (roomLevel !== levelId) {
      skip(id, "other_level", "This room is on another level.");
      continue;
    }
    if (bounds?.kind === "bounded" && bounds.open) {
      skip(id, "open", "The room is no longer closed. Its last outline is not current.");
      continue;
    }
    if (room.kind === "room" && room.placement && (!roomPlacement || roomPlacement.holes?.length || roomPlacement.slope)) {
      skip(id, "unsupported", "The room's placement is not a flat area without holes.");
      continue;
    }
    const outline = room.kind === "room" ? roomPlacement?.outline ?? room.outline : bounds?.kind === "outline" || bounds?.kind === "bounded" ? bounds.outline : undefined;
    vertices += outline?.length ?? 0;
    if (vertices > MAX_VERTICES) return tooManyVertices();
    const shape = outline && orthogonalRing(outline);
    if (!shape || areaOutlineProblem(nearOrigin(shape))) {
      skip(id, "unsupported", "This read needs the room's own simple outline with edges on X or Y axes.");
      continue;
    }
    candidates.push(id);
    if (intersects(floorBox, boxOf(shape))) edges.push(...stripEdges(shape, id));
  }
  if (excluded.some(({ code }) => code !== "other_level" && code !== "outside")) {
    return notChecked("Some supplied room outlines could not be checked. Coverage is unknown.");
  }
  const result = regionsOf(floorBox, edges);
  // Both calculations use the original edges. Allow only accumulated floating point roundoff.
  const roundoff = planAreaMm2 * Number.EPSILON * MAX_VERTICES * MAX_VERTICES;
  if (!result || Math.abs(result.coveredMm2 + result.unclaimedMm2 - planAreaMm2) > roundoff) {
    return notChecked("The slab area could not be reconciled with its plan regions. Check the stored slab outline and openings.");
  }
  for (const id of candidates) if (!result.checked.has(id)) skip(id, "outside", "No positive area of this room lies on the solid slab.");
  excluded.sort((a, b) => a.roomId < b.roomId ? -1 : a.roomId > b.roomId ? 1 : 0);
  return {
    status: "checked", scope: "supplied_rooms_only", slabId, levelId, checkedRoomIds: candidates.filter((id) => result.checked.has(id)), excluded,
    floorArea: area(planAreaMm2), coveredArea: area(result.coveredMm2),
    unclaimed: { area: area(result.unclaimedMm2), regionCount: result.unclaimedCount, regions: result.unclaimed },
    overlap: { area: area(result.overlapMm2), regionCount: result.overlapCount, regions: result.overlap },
  };
}
