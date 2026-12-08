import { areaConvexPieces, type PlanPoint } from "./area-pieces";

/**
 * How much two plan footprints share, for the duplicate-footprint check.
 *
 * A footprint is an outline with holes. Both are cut into convex pieces
 * (`areaConvexPieces`), each pair of pieces is clipped one against the
 * other, and the shared area is the sum. Cost: pieces of one times pieces of
 * the other, a handful for the rectangles and L shapes this sees.
 */

export interface Footprint {
  readonly outline: readonly PlanPoint[];
  readonly holes?: ReadonlyArray<readonly PlanPoint[]>;
}

function area(poly: readonly PlanPoint[]): number {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j]!;
    const b = poly[i]!;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

function ccw(poly: readonly PlanPoint[]): readonly PlanPoint[] {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += poly[j]!.x * poly[i]!.y - poly[i]!.x * poly[j]!.y;
  return s < 0 ? [...poly].reverse() : poly;
}

/** The part of convex `subject` inside convex `clip` (Sutherland–Hodgman). */
function clipConvex(subject: readonly PlanPoint[], clip: readonly PlanPoint[]): PlanPoint[] {
  let out: PlanPoint[] = [...subject];
  const c = ccw(clip);
  for (let i = 0; i < c.length && out.length > 0; i++) {
    const a = c[i]!;
    const b = c[(i + 1) % c.length]!;
    const inside = (p: PlanPoint) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0;
    const cut = (p: PlanPoint, q: PlanPoint): PlanPoint => {
      const d1 = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
      const d2 = (b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x);
      const t = d1 / (d1 - d2);
      return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
    };
    const input = out;
    out = [];
    for (let k = 0; k < input.length; k++) {
      const p = input[k]!;
      const q = input[(k + 1) % input.length]!;
      if (inside(q)) {
        if (!inside(p)) out.push(cut(p, q));
        out.push(q);
      } else if (inside(p)) {
        out.push(cut(p, q));
      }
    }
  }
  return out;
}

/** Plan area of a footprint, mm². */
export function footprintArea(f: Footprint): number {
  return areaConvexPieces(f.outline, f.holes ?? []).reduce((sum, piece) => sum + area(piece), 0);
}

/** Plan area two footprints share, mm². */
export function sharedFootprintArea(a: Footprint, b: Footprint): number {
  const pa = areaConvexPieces(a.outline, a.holes ?? []);
  const pb = areaConvexPieces(b.outline, b.holes ?? []);
  let shared = 0;
  for (const x of pa) for (const y of pb) shared += area(clipConvex(x, y));
  return shared;
}
