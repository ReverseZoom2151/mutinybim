import {
  elementsOfKind, hostSolidBlocks, levelOf, lineJoinsOf, localBounds, partToWorld, placedGeometry, planGraphicsContext,
  recordsOfKinds, wallBodyProfile, type HostBlock, type Level, type ModelState, type Vec2, type Wall,
} from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { asStair, stairGeometry, stairLayout, STAIR_KIND } from "./kinds";
import { DOOR_PLAN_GRAPHICS, resolveDoorOperation } from "./graphics";
import { DOOR_OPERATIONS } from "./parameters";

export const WALKER_FOOT_Z = 50;
export const WALKER_HEAD_Z = 1750;
interface Obstacle extends HostBlock { readonly id: string; readonly obstruction?: string }

function wallOutline(wall: Wall): Vec2[] {
  const { start, end, thickness } = wall;
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  if (!length) return [];
  const dx = -(end.y - start.y) * thickness / (2 * length);
  const dy = (end.x - start.x) * thickness / (2 * length);
  return [start, end].map(p => ({ x: p.x + dx, y: p.y + dy }))
    .concat([end, start].map(p => ({ x: p.x - dx, y: p.y - dy })));
}

/** Collect physical footprints relative to the selected storey. */
export function floorObstacles(model: ModelState, level: Level) {
  const obstacles: Obstacle[] = [];
  const unresolved = new Set<string>();
  const walls: Wall[] = [];
  const levelWalls: Wall[] = [];
  for (const wall of elementsOfKind(model.elements, "wall")) {
    const wallLevel = levelOf(model.elements, wall);
    if (!wallLevel) { unresolved.add(wall.id); continue; }
    const dz = wallLevel.elevationMm - level.elevationMm;
    const profile = wallBodyProfile(wall);
    const minZ = profile && profile.length >= 2 ? Math.min(...profile.map(p => p.baseMm)) + dz : dz;
    const maxZ = profile && profile.length >= 2 ? Math.max(...profile.map(p => p.topMm)) + dz : dz + wall.height;
    if (minZ >= WALKER_HEAD_Z || maxZ <= WALKER_FOOT_Z) continue;
    walls.push(wall);
    if (wallLevel.id === level.id) levelWalls.push(wall);
    const blocks = hostSolidBlocks(model.elements, wall, wall.height, profile)
      ?? [{ outline: lineJoinsOf(model.elements, wall.id)?.outline ?? wallOutline(wall), z0: 0, z1: wall.height }];
    for (const rawBlock of blocks) {
      if (!rawBlock.outline.length) continue;
      const block: HostBlock = dz === 0 ? rawBlock : { ...rawBlock, z0: rawBlock.z0 + dz, z1: rawBlock.z1 + dz }
      if (!block.tilt0 && !block.tilt1 && (block.z0 >= WALKER_HEAD_Z || block.z1 <= WALKER_FOOT_Z)) continue;
      obstacles.push({ ...block, id: wall.id });
    }
  }
  const add = (id: string, outline: readonly Vec2[], z0 = 0, z1 = WALKER_HEAD_Z) => {
    if (z1 > WALKER_FOOT_Z && z0 < WALKER_HEAD_Z) obstacles.push({ id, outline, z0, z1 });
  };
  for (const c of elementsOfKind(model.elements, "component")) {
    if (c.category !== "casework" && c.category !== "furniture") continue;
    const floor = levelOf(model.elements, c);
    if (!floor) unresolved.add(c.id);
    else if (floor.id === level.id) {
      const x = c.size.x / 2, y = c.size.y / 2;
      add(c.id, corners(-x, -y, x, y).map(p => partToWorld(c, p)));
    }
  }
  for (const part of elementsOfKind(model.elements, "part")) {
    if (part.planned) continue;
    const type = model.elements[part.typeId], floor = levelOf(model.elements, part);
    if (!floor || type?.kind !== "part_type") { unresolved.add(part.id); continue; }
    const geometry = placedGeometry(type, part);
    if (!geometry.length) { unresolved.add(part.id); continue; }
    const { min, max } = localBounds(geometry);
    const z = floor.elevationMm - level.elevationMm + part.offsetMm;
    add(part.id, corners(min[0], min[1], max[0], max[1]).map(p => partToWorld(part, p)), z + min[2], z + max[2]);
  }
  for (const el of recordsOfKinds(model.elements, [STAIR_KIND])) {
    const stair = asStair(el);
    const base = stair && model.elements[stair.levelId];
    const g = stair && stairGeometry(stair, model.elements);
    if (!stair || !g || base?.kind !== "level" || g.runMm <= 0) { unresolved.add(el.id); continue; }
    const layout = stairLayout(stair, g, base.elevationMm - level.elevationMm);
    for (const f of layout.flights) {
      const edge = (p: Vec2, sign: number) => ({ x: p.x + sign * f.n.x * f.widthMm / 2, y: p.y + sign * f.n.y * f.widthMm / 2 });
      add(el.id, [edge(f.start, 1), edge(f.end, 1), edge(f.end, -1), edge(f.start, -1)], f.z0, f.z1);
    }
    for (const l of layout.landings) add(el.id, l.outline, l.zBot, l.zTop);
  }

  // Reuse the handed plan geometry. A jammed swing closes the whole portal.
  const ctx = planGraphicsContext(model, { scale: 50, detail: "medium", drawing: "view", levelId: level.id });
  const fixtures = obstacleIndex(obstacles);
  for (const door of elementsOfKind(model.elements, "opening")) {
    if (door.openingType !== "door") continue;
    const floor = levelOf(model.elements, door);
    if (!floor) { unresolved.add(door.id); continue; }
    if (floor.id !== level.id) continue;
    const operation = resolveDoorOperation(door, model.elements);
    if (!DOOR_OPERATIONS.some(op => op === operation && op.includes("SWING"))) {
      unresolved.add(door.id);
      continue;
    }
    const graphics = DOOR_PLAN_GRAPHICS.planGraphics(door, ctx);
    if (!graphics) { unresolved.add(door.id); continue; }
    const mask = graphics[0];
    let swinging = false;
    for (const g of graphics) {
      if (g.form === "polyline" && g.closed && g.pen !== "none") add(door.id, g.points);
      if (g.form !== "arc" || Math.abs(g.sweepDeg) !== 90) continue;
      swinging = true;
      const a = g.startDeg * Math.PI / 180;
      const candidate = fixtures(g.center, g.radiusMm).find(o => {
        if (o.id === door.hostId) return false;
        const local = o.outline.map(p => {
          const x = p.x - g.center.x, y = p.y - g.center.y;
          return { x: x * Math.cos(a) + y * Math.sin(a), y: Math.sign(g.sweepDeg) * (y * Math.cos(a) - x * Math.sin(a)) };
        });
        // Clip to the quarter-plane, then test its nearest point against the swept radius.
        const quadrant = clip(clip(local, p => p.x), p => p.y);
        return quadrant.some((p, i) => {
          const q = quadrant[(i + 1) % quadrant.length]!;
          const dx = q.x - p.x, dy = q.y - p.y;
          const t = Math.max(0, Math.min(1, -(p.x * dx + p.y * dy) / (dx * dx + dy * dy || 1)));
          return Math.hypot(p.x + dx * t, p.y + dy * t) <= g.radiusMm;
        });
      });
      if (candidate && mask?.form === "polyline") {
        obstacles.push({ id: door.id, obstruction: candidate.id, outline: mask.points, z0: 0, z1: door.height });
      }
    }
    if (!swinging) unresolved.add(door.id);
  }
  return { obstacles, walls, levelWalls, unresolvedIds: [...unresolved].sort() };
}

function corners(x0: number, y0: number, x1: number, y1: number) {
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

function clip(poly: readonly Vec2[], distance: (p: Vec2) => number): Vec2[] {
  const out: Vec2[] = [];
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length]!;
    const a = distance(p), b = distance(q);
    if (a >= 0) out.push(p);
    if ((a >= 0) !== (b >= 0)) {
      const t = a / (a - b);
      out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  });
  return out;
}

// Bound index growth for unusually long walls and avoid a door x fixture scan.
function obstacleIndex(blocks: readonly Obstacle[]) {
  const bins = new Map<number, Obstacle[]>(), large: Obstacle[] = [];
  const cell = (x: number) => Math.floor(x / 4000);
  for (const b of blocks) {
    const xs = b.outline.map(p => cell(p.x));
    const lo = Math.min(...xs), hi = Math.max(...xs);
    if (hi - lo > 64 || !Number.isSafeInteger(lo) || !Number.isSafeInteger(hi)) { large.push(b); continue; }
    for (let x = lo; x <= hi; x++) {
      const bin = bins.get(x);
      if (bin) bin.push(b);
      else bins.set(x, [b]);
    }
  }
  const all = blocks.slice();
  return (p: Vec2, radius: number) => {
    const lo = cell(p.x - radius), hi = cell(p.x + radius);
    if (hi - lo > 64 || !Number.isSafeInteger(lo) || !Number.isSafeInteger(hi)) return all;
    const near = new Set(large);
    for (let x = lo; x <= hi; x++) for (const b of bins.get(x) ?? []) near.add(b);
    return [...near];
  };
}

export interface EgressWalkSpec {
  readonly level: string;
  readonly path: readonly { readonly x: Measure; readonly y: Measure }[];
  readonly corridorWidth: Measure;
}
export interface EgressWalkLeg {
  readonly distance: Measure;
  readonly clearWidth: Measure;
  readonly limitingIds: readonly string[];
}
export interface EgressWalkResult {
  readonly status: "measured" | "blocked" | "unknown";
  readonly distance: Measure;
  readonly clearWidth: Measure | null;
  readonly legs: readonly EgressWalkLeg[];
  readonly unresolvedIds: readonly string[];
}

const mm = (value: number) => measure("length", value, "mm");
function lengthMm(value: Measure): number {
  const n = measureIn(value, "mm");
  if (!Number.isFinite(n)) throw new Error("Expected a finite length");
  return n;
}

/** A conservative continuous strip per straight leg. No turns, headroom or code verdict. */
export function evaluateEgressWalk(model: ModelState, spec: EgressWalkSpec): EgressWalkResult {
  const level = model.elements[spec.level];
  if (level?.kind !== "level") throw new Error("Expected an existing level");
  const width = lengthMm(spec.corridorWidth);
  if (width <= 0 || spec.path.length < 2 || spec.path.length > 65) throw new Error("Expected a positive corridor width and 2 to 65 route points");
  const path = spec.path.map(p => ({ x: lengthMm(p.x), y: lengthMm(p.y) }));
  const { obstacles, unresolvedIds } = floorObstacles(model, level);
  const legs: EgressWalkLeg[] = [];
  let distance = 0, minimum = width;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!, b = path[i]!;
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (!Number.isFinite(length) || !length) throw new Error("Expected distinct consecutive route points");
    const dx = (b.x - a.x) / length, dy = (b.y - a.y) / length;
    let left = width / 2, right = width / 2;
    let leftIds: string[] = [], rightIds: string[] = [];
    const hits = new Set<string>();
    for (const o of obstacles) {
      const local = o.outline.map(p => ({
        x: (p.x - a.x) * dx + (p.y - a.y) * dy,
        y: (p.y - a.y) * dx - (p.x - a.x) * dy,
      }));
      const strip = clip(clip(local, p => p.x), p => length - p.x);
      if (!strip.length) continue;
      const ys = strip.map(p => p.y);
      const lo = Math.min(...ys), hi = Math.max(...ys);
      const ids = o.obstruction ? [o.id, o.obstruction] : [o.id];
      if (lo <= 0 && hi >= 0) ids.forEach(id => hits.add(id));
      else if (lo > 0 && lo < left) { left = lo; leftIds = ids; }
      else if (hi < 0 && -hi < right) { right = -hi; rightIds = ids; }
    }
    const clear = hits.size ? 0 : left + right;
    distance += length;
    minimum = Math.min(minimum, clear);
    const limitingIds = [...(hits.size ? hits : new Set([...leftIds, ...rightIds]))].sort();
    legs.push({ distance: mm(length), clearWidth: mm(clear), limitingIds });
  }
  const status = minimum === 0 ? "blocked" : unresolvedIds.length ? "unknown" : "measured";
  return { status, distance: mm(distance), clearWidth: status === "unknown" ? null : mm(minimum), legs, unresolvedIds };
}
