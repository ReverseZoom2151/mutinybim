import { measure, type Measure } from "@permitzip/bim-units";
import { areaHolesProblem, areaOutlineProblem } from "../placement/area-holes";
import { areaOf } from "../placement/geometric-math";
import { hostedIds } from "../qto/hosted";
import { slabCutKinds } from "../surfaces/floor-junction-clearance";
import type { BimElement, Level, Vec2 } from "../types";
import { visitDiagonalCoverage, type CoverageRing } from "./floor-coverage-diagonal";
import { boxOf, type Box } from "./space-geometry";

const MAX_ROOMS = 64;
const MAX_VERTICES = 512;
const MAX_REGIONS_PER_KIND = 64;
const MAX_DIAGONAL_REGIONS_PER_KIND = 24;
const area = (mm2: number): Measure => measure("area", mm2, "mm2");
const cellArea = (mm2: number, surfaceFactor: number | undefined) => ({
  area: area(mm2),
  ...(surfaceFactor === undefined ? {} : { surfaceArea: area(mm2 * surfaceFactor) }),
});
const point = (x: number, y: number) => ({ x: measure("length", x, "mm"), y: measure("length", y, "mm") });

export interface FloorRoomCoverageExclusion {
  readonly roomId: string;
  readonly code: "missing" | "unsupported" | "open" | "other_level" | "outside" | "vertical_separation";
  readonly reason: string;
  /** Room's floor minus slab top, for a known vertical separation. */
  readonly verticalGap?: Measure;
}

export interface FloorRoomCoverageRegion {
  readonly min: { readonly x: Measure; readonly y: Measure };
  readonly max: { readonly x: Measure; readonly y: Measure };
  /** Horizontal plan area, even on a sloped slab. */
  readonly area: Measure;
  /** Area of this cell lifted to the same slab face, present for a nonzero slope. */
  readonly surfaceArea?: Measure;
  readonly roomIds: readonly string[];
  /** True cell outline for diagonal sweeps. Min and max are its bounds. */
  readonly outline?: readonly { readonly x: Measure; readonly y: Measure }[];
}

export interface FloorRoomCoverageAreas {
  readonly area: Measure;
  /** Exact number of sweep cells, even if only some fit in the report. */
  readonly regionCount: number;
  readonly regions: readonly FloorRoomCoverageRegion[];
}

export type FloorRoomCoverageMode = "plan" | "horizontal_contact";

export type FloorRoomCoverage =
  | { readonly status: "not_checked"; readonly slabId: string; readonly reason: string; readonly excluded: readonly FloorRoomCoverageExclusion[] }
  | {
      readonly status: "checked";
      readonly scope: "supplied_rooms_only" | "horizontal_contact";
      /** The checked slab top, present only for horizontal contact. */
      readonly contactElevation?: Measure;
      readonly slabId: string;
      readonly levelId: string;
      readonly checkedRoomIds: readonly string[];
      readonly excluded: readonly FloorRoomCoverageExclusion[];
      /** Horizontal plan area; compare against the other plan-area fields. */
      readonly floorArea: Measure;
      readonly coveredArea: Measure;
      readonly unclaimed: FloorRoomCoverageAreas;
      readonly overlap: FloorRoomCoverageAreas;
      /** Areas measured along this slab's one sloped plane, not room surface areas or 3D contact. */
      readonly slabSurface?: {
        readonly floorArea: Measure;
        readonly coveredArea: Measure;
        readonly unclaimedArea: Measure;
        readonly overlapArea: Measure;
      };
    };

function straightRing(outline: readonly Vec2[]): readonly Vec2[] | undefined {
  const first = outline[0], last = outline[outline.length - 1];
  if (!first || !last) return;
  const ring = first.x === last.x && first.y === last.y ? outline.slice(0, -1) : outline;
  if (ring.length < 3 || !ring.every((p, i) => {
    const next = ring[(i + 1) % ring.length]!;
    return Number.isFinite(p.x) && Number.isFinite(p.y) && (p.x !== next.x || p.y !== next.y);
  })) return;
  return ring;
}

function isOrthogonal({ points }: CoverageRing): boolean {
  return points.every((p, i) => {
    const q = points[(i + 1) % points.length]!;
    return p.x === q.x || p.y === q.y;
  });
}

/** Use the native area checks close to their origin to avoid unrelated eastings spoiling small areas. */
function nearOrigin(ring: readonly Vec2[], origin = ring[0]!): Vec2[] {
  return ring.map((p) => ({ x: p.x - origin.x, y: p.y - origin.y }));
}

function validSlope(slope: { readonly rise: number; readonly directionDeg: number } | undefined): boolean {
  return slope === undefined || (Number.isFinite(slope.rise) && Number.isFinite(slope.directionDeg));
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
function regionsOf(floor: Box, edges: readonly StripEdge[], surfaceFactor: number | undefined) {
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
          unclaimed.push({ min: point(x0, y0), max: point(x1, y1), ...cellArea(mm2, surfaceFactor), roomIds: [] });
        }
      } else {
        for (const id of active) checked.add(id);
        coveredMm2 += mm2;
        if (active.size > 1) {
          overlapCount++;
          overlapMm2 += mm2;
          if (overlap.length < MAX_REGIONS_PER_KIND) {
            overlap.push({ min: point(x0, y0), max: point(x1, y1), ...cellArea(mm2, surfaceFactor), roomIds: [...active].sort() });
          }
        }
      }
    }
    if (slabSolid || active.size) return undefined;
  }
  if (!Number.isFinite(unclaimedMm2 + coveredMm2)) return undefined;
  return { checked, coveredMm2, unclaimedMm2, overlapMm2, unclaimedCount, overlapCount, unclaimed, overlap };
}

function diagonalRegionsOf(rings: readonly CoverageRing[], surfaceFactor: number | undefined) {
  const unclaimed: FloorRoomCoverageRegion[] = [], overlap: FloorRoomCoverageRegion[] = [];
  const checked = new Set<string>();
  let unclaimedMm2 = 0, overlapMm2 = 0, coveredMm2 = 0, unclaimedCount = 0, overlapCount = 0;
  const problem = visitDiagonalCoverage(rings, (mm2, active, region) => {
    const sample = (target: FloorRoomCoverageRegion[]) => {
      if (target.length >= MAX_DIAGONAL_REGIONS_PER_KIND) return;
      const { box, outline } = region();
      target.push({
        min: point(box.minX, box.minY), max: point(box.maxX, box.maxY), ...cellArea(mm2, surfaceFactor), roomIds: [...active].sort(),
        outline: outline.map(({ x, y }) => point(x, y)),
      });
    };
    if (active.size === 0) {
      unclaimedCount++;
      unclaimedMm2 += mm2;
      sample(unclaimed);
    } else {
      for (const id of active) checked.add(id);
      coveredMm2 += mm2;
      if (active.size > 1) {
        overlapCount++;
        overlapMm2 += mm2;
        sample(overlap);
      }
    }
  });
  return { problem, result: { checked, coveredMm2, unclaimedMm2, overlapMm2, unclaimedCount, overlapCount, unclaimed, overlap } };
}

/**
 * Plan evidence for a straight-edged slab and explicitly named, straight-edged rooms.
 * The supplied lookup can be a model slice. Never search for other rooms.
 * A missing or unreadable room makes the answer unknown, not zero. Subtract
 * each footprint's own holes. For a single sloped slab plane, also measure
 * the projected regions on that plane. Optional horizontal contact checks
 * the modeled slab top and room floor datums before building the same planar
 * partition. Pass native records including the slab's hosted cutters. The
 * legacy lookup supports authored-outline plan area only. Neither mode reports
 * installed contact or a volume clash.
 */
export function floorRoomCoverage(records: Readonly<Record<string, BimElement>> | ((id: string) => BimElement | undefined), slabId: string, roomIds: readonly string[], levels: readonly Level[],
  mode: FloorRoomCoverageMode = "plan"): FloorRoomCoverage {
  const excluded: FloorRoomCoverageExclusion[] = [];
  const notChecked = (reason: string): FloorRoomCoverage => ({ status: "not_checked", slabId, reason, excluded });
  if (mode !== "plan" && mode !== "horizontal_contact") return notChecked("Choose plan or horizontal contact coverage.");
  const find = typeof records === "function" ? records : (id: string) => records[id];
  const slab = find(slabId);
  if (!slab) return notChecked("The slab is not in this read. Add its ID to the script's reads.");
  if (slab.kind !== "slab") return notChecked("Choose a native straight-edged slab. This check does not cover curved or multi-plane faces.");
  if (typeof records !== "function") {
    const kinds = slabCutKinds();
    if (kinds.length > 0 && hostedIds(records, slabId).some((id) => {
      const row = records[id];
      return row && kinds.includes(row.kind);
    })) return notChecked("The slab has a hosted cut whose geometry is not measured by this coverage check.");
  } else if (mode === "horizontal_contact") {
    return notChecked("Contact needs the native records that show any cuts hosted by the slab.");
  }
  if (slab.placement && slab.placement.kind !== "area") return notChecked("The slab's placement is not a plan area.");
  const placement = slab.placement?.kind === "area" ? slab.placement : undefined;
  // Legacy room records name their level, while a slab or space stores
  // an ID. Only a unique exact name is evidence of that ID. Don't apply view
  // matching heuristics, which can deliberately conflate different levels.
  const levelIdsByName = new Map<string, string | undefined>();
  const levelsById = new Map<string, Level>();
  for (const level of levels) {
    levelsById.set(level.id, level);
    levelIdsByName.set(level.name, levelIdsByName.has(level.name) ? undefined : level.id);
  }
  const levelId = placement?.levelId ?? levelIdsByName.get(slab.partition?.level ?? "");
  if (!levelId || !levelsById.has(levelId)) return notChecked("This slab does not have a known level.");
  if (!validSlope(placement?.slope)) return notChecked("This slab does not have a readable slope.");
  let contactTop: number | undefined;
  if (mode === "horizontal_contact") {
    const level = levelsById.get(levelId)!;
    if ((placement?.slope?.rise ?? 0) !== 0 || !Number.isFinite(slab.thickness) || slab.thickness <= 0 ||
        !Number.isFinite(level.elevationMm) || (placement && (placement.vertical !== "top" || !Number.isFinite(placement.offsetMm)))) {
      return notChecked("Contact needs a straight-edged horizontal slab with its top at a known level and offset.");
    }
    contactTop = level.elevationMm + (placement?.offsetMm ?? 0);
    if (!Number.isFinite(contactTop)) return notChecked("The slab top elevation could not be read.");
  }
  if (roomIds.length === 0 || roomIds.length > MAX_ROOMS) return notChecked(`Supply 1 to ${MAX_ROOMS} explicitly named rooms or spaces.`);
  const tooManyVertices = () => notChecked(`Read no more than ${MAX_VERTICES} slab, hole and room corners together.`);
  const rawFloor = placement?.outline ?? slab.outline;
  const rawHoles = placement?.holes ?? [];
  let vertices = rawFloor.length + rawHoles.reduce((n, ring) => n + ring.length, 0);
  if (vertices > MAX_VERTICES) return tooManyVertices();
  const floorOutline = straightRing(rawFloor);
  if (!floorOutline) return notChecked("The slab needs a simple outline with straight edges.");
  const holes: (readonly Vec2[])[] = [];
  for (const rawHole of rawHoles) {
    const hole = straightRing(rawHole);
    if (!hole) return notChecked("Every slab opening needs a simple outline with straight edges.");
    holes.push(hole);
  }
  const localOutline = nearOrigin(floorOutline);
  const localHoles = holes.map((ring) => nearOrigin(ring, floorOutline[0]!));
  const floorProblem = holes.length ? areaHolesProblem(localOutline, localHoles) : areaOutlineProblem(localOutline);
  if (floorProblem) return notChecked(`The slab plan could not be checked: ${floorProblem}.`);
  const { planAreaMm2, surfaceAreaMm2 } = areaOf({ outline: localOutline, holes: localHoles, slope: placement?.slope });
  if (!(planAreaMm2 > 0) || !Number.isFinite(planAreaMm2)) return notChecked("The slab does not have a readable positive net plan area.");
  const hasSlope = (placement?.slope?.rise ?? 0) !== 0;
  // A single planar slope changes every partition cell by the same area ratio.
  const surfaceFactor = hasSlope ? surfaceAreaMm2 / planAreaMm2 : undefined;
  if (hasSlope && !Number.isFinite(surfaceAreaMm2)) return notChecked("The slab does not have a readable sloped surface area.");
  const floorBox = boxOf(floorOutline);
  const rings: CoverageRing[] = [floorOutline, ...holes].map((points) => ({ points }));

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
    if (!roomLevel || !levelsById.has(roomLevel) || (bounds?.kind === "bounded" && bounds.levelId !== roomLevel)) {
      skip(id, "unsupported", "This room's level is missing or ambiguous. Read the model's levels and check the room's level.");
      continue;
    }
    if (mode === "plan" && roomLevel !== levelId) {
      skip(id, "other_level", "This room is on another level.");
      continue;
    }
    if (bounds?.kind === "bounded" && bounds.open) {
      skip(id, "open", "The room is no longer closed. Its last outline is not current.");
      continue;
    }
    if ((room.kind === "room" && room.placement && !roomPlacement) || !validSlope(roomPlacement?.slope)) {
      skip(id, "unsupported", "The room's placement is not a readable plan area.");
      continue;
    }
    const outline = room.kind === "room" ? roomPlacement?.outline ?? room.outline : bounds?.kind === "outline" || bounds?.kind === "bounded" ? bounds.outline : undefined;
    const rawRoomHoles = roomPlacement?.holes ?? [];
    vertices += (outline?.length ?? 0) + rawRoomHoles.reduce((n, ring) => n + ring.length, 0);
    if (vertices > MAX_VERTICES) return tooManyVertices();
    const shape = outline && straightRing(outline);
    if (!shape || areaOutlineProblem(nearOrigin(shape))) {
      skip(id, "unsupported", "This read needs the room's own simple outline with straight edges.");
      continue;
    }
    const roomHoles = rawRoomHoles.map(straightRing);
    if (roomHoles.some((ring) => ring === undefined)) {
      skip(id, "unsupported", "Each room opening needs a simple outline with straight edges.");
      continue;
    }
    const holeRings = roomHoles.filter((ring) => ring !== undefined);
    const holeProblem = areaHolesProblem(nearOrigin(shape), holeRings.map((ring) => nearOrigin(ring, shape[0]!)));
    if (holeProblem) {
      skip(id, "unsupported", `The room openings could not be checked: ${holeProblem}.`);
      continue;
    }
    if (contactTop !== undefined) {
      const roomDatum = levelsById.get(roomLevel)!.elevationMm;
      const bottom = roomDatum + (roomPlacement?.offsetMm ?? 0);
      if (!Number.isFinite(bottom) || (roomPlacement && (roomPlacement.vertical !== "bottom" || (roomPlacement.slope?.rise ?? 0) !== 0))) {
        skip(id, "unsupported", "Contact needs a readable horizontal lower room face.");
        continue;
      }
      const gap = bottom - contactTop;
      // This is modeled coincidence. Do not equate any engineering clearance with contact.
      const roundoff = Math.max(1, Math.abs(bottom), Math.abs(contactTop)) * Number.EPSILON * 4;
      if (Math.abs(gap) > roundoff) {
        excluded.push({ roomId: id, code: "vertical_separation",
          reason: "The modeled room floor is at a different elevation from the slab top.",
          verticalGap: measure("length", gap, "mm") });
        continue;
      }
    }
    candidates.push(id);
    if (intersects(floorBox, boxOf(shape))) {
      // The room's outline and its own interior holes toggle the SAME room
      // flag. They never remove the slab or suppress a different room's claim.
      for (const points of [shape, ...holeRings]) rings.push({ points, roomId: id });
    }
  }
  if (excluded.some(({ code }) => code !== "other_level" && code !== "outside" && code !== "vertical_separation")) {
    return notChecked("Some supplied room outlines could not be checked. Coverage is unknown.");
  }
  const diagonal = rings.every(isOrthogonal) ? undefined : diagonalRegionsOf(rings, surfaceFactor);
  if (diagonal?.problem === "complex") return notChecked("The supplied outlines cross too many times to check together. Read a smaller room selection.");
  if (diagonal?.problem === "unreadable") return notChecked("The diagonal plan could not be measured from these stored coordinates.");
  const result = diagonal ? diagonal.result : regionsOf(floorBox, rings.flatMap(({ points, roomId }) => stripEdges(points, roomId)), surfaceFactor);
  // Both calculations use the original edges. Allow only accumulated floating point roundoff.
  const roundoff = planAreaMm2 * Number.EPSILON * MAX_VERTICES * MAX_VERTICES;
  if (!result || !Number.isFinite(result.coveredMm2 + result.unclaimedMm2) || Math.abs(result.coveredMm2 + result.unclaimedMm2 - planAreaMm2) > roundoff) {
    return notChecked("The slab area could not be reconciled with its plan regions. Check the stored slab outline and openings.");
  }
  for (const id of candidates) if (!result.checked.has(id)) skip(id, "outside", "No positive area of this room lies on the solid slab.");
  excluded.sort((a, b) => a.roomId < b.roomId ? -1 : a.roomId > b.roomId ? 1 : 0);
  return {
    status: "checked", scope: mode === "plan" ? "supplied_rooms_only" : "horizontal_contact", slabId, levelId,
    ...(contactTop === undefined ? {} : { contactElevation: measure("length", contactTop, "mm") }),
    checkedRoomIds: candidates.filter((id) => result.checked.has(id)), excluded,
    floorArea: area(planAreaMm2), coveredArea: area(result.coveredMm2),
    unclaimed: { area: area(result.unclaimedMm2), regionCount: result.unclaimedCount, regions: result.unclaimed },
    overlap: { area: area(result.overlapMm2), regionCount: result.overlapCount, regions: result.overlap },
    ...(surfaceFactor !== undefined ? { slabSurface: {
      floorArea: area(surfaceAreaMm2),
      coveredArea: area(result.coveredMm2 * surfaceFactor),
      unclaimedArea: area(result.unclaimedMm2 * surfaceFactor),
      overlapArea: area(result.overlapMm2 * surfaceFactor),
    } } : {}),
  };
}
