// SPDX-License-Identifier: Apache-2.0
import { clippedFaceContact, linkedFacesUsable, segmentInterval3, type KeepPlane } from "@permitzip/bim-kernel";
import { aabbOfPoints, growAabb, p3, triangleNormal, type Aabb, type Convex, type P3 } from "./convex";

const dot = (p: P3, n: P3) => p.x * n.x + p.y * n.y + p.z * n.z;

function pointAt(xyz: readonly number[], i: number): P3 | undefined {
  const x = xyz[i], y = xyz[i + 1], z = xyz[i + 2];
  return x === undefined || y === undefined || z === undefined ? undefined : p3(x, y, z);
}

/** A point on a crossing, null for a miss, undefined if the bounds review
 * must stand. An entire run inside the bounds could lie inside material
 * without crossing a face. Only a closed shell can rule out containment. */
export function linkedFaceCrossing(pieces: readonly Convex[], box: Aabb, xyz: readonly number[], tolerance: number,
  kind: "run" | "fitting" | "zone" = "run"): P3 | null | undefined {
  if (!pieces.length || !linkedFacesUsable(xyz)) return undefined;
  // Fittings can have several short pieces. An incomplete deck cannot
  // clear any of them merely because the supplied faces miss their ports.
  if (kind === "fitting" && !matchesShell(box, xyz)) return undefined;
  let enclosed = false;
  for (const piece of pieces) {
    const ranges = piece.normals.map(n => {
      const values = piece.points.map(p => dot(p, n));
      return { n, lo: Math.min(...values) + tolerance, hi: Math.max(...values) - tolerance };
    });
    if (ranges.length < 3 || ranges.some(({ lo, hi }) => !Number.isFinite(lo) || !Number.isFinite(hi))) return undefined;
    const thin = ranges.some(({ lo, hi }) => lo >= hi);
    const planes = ranges.flatMap(({ n, lo, hi }) => [
      { normal: n, constant: -lo }, { normal: p3(-n.x, -n.y, -n.z), constant: hi },
    ]);
    const bounds = aabbOfPoints(piece.points);
    const { min, max } = bounds;
    const inside = min.x >= box.min.x && min.y >= box.min.y && min.z >= box.min.z &&
      max.x <= box.max.x && max.y <= box.max.y && max.z <= box.max.z;
    // A short port almost buried in a deck can extend outside the box
    // only by the tolerance. Test containment on the same inset solid
    // that we clip faces against. Keep open through-surface rules intact.
    const nearInside = !inside && kind !== "zone" && tolerance > 0 &&
      (thin || !insetExtendsOutside(piece.points, bounds, planes, box)) && matchesShell(box, xyz);
    if (inside || nearInside) {
      // Faceted round sections can fall short of the actual pipe surface.
      const footprint = piece.facetMm ? growAabb(bounds, piece.facetMm) : bounds;
      if (kind !== "zone" && matchesShell(box, xyz) && missesPlan(footprint.min, footprint.max, xyz)) continue;
      enclosed = true;
    }
    // A short bend can have no inset left. Preserve review unless its
    // footprint missed above. A later port can still prove a crossing.
    if (thin) { enclosed = true; continue; }
    for (let i = 0; i < xyz.length; i += 9) {
      // Most faces are clear on the first axis, so read one axis at a time.
      // A missing number is incomplete evidence, as above: the review must stand.
      const x = xyz[i], bx = xyz[i + 3], cx = xyz[i + 6];
      if (x === undefined || bx === undefined || cx === undefined) return undefined;
      if (Math.max(x, bx, cx) <= min.x || Math.min(x, bx, cx) >= max.x) continue;
      const y = xyz[i + 1], by = xyz[i + 4], cy = xyz[i + 7];
      if (y === undefined || by === undefined || cy === undefined) return undefined;
      if (Math.max(y, by, cy) <= min.y || Math.min(y, by, cy) >= max.y) continue;
      const z = xyz[i + 2], bz = xyz[i + 5], cz = xyz[i + 8];
      if (z === undefined || bz === undefined || cz === undefined) return undefined;
      if (Math.max(z, bz, cz) <= min.z || Math.min(z, bz, cz) >= max.z) continue;
      const contact = clippedFaceContact([p3(x, y, z), p3(bx, by, bz), p3(cx, cy, cz)], planes);
      if (contact?.kind === "interior") return contact.pointMm;
    }
  }
  return enclosed ? undefined : null;
}

// One exterior point in the convex inset is enough: it cannot also
// reach material without crossing a face. If no such point is found,
// leave the bounds review in place unless the entire footprint misses.
function insetExtendsOutside(points: readonly P3[], bounds: Aabb, planes: readonly KeepPlane[], box: Aabb): boolean {
  const { min, max } = bounds;
  const centre = p3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2);
  // Match the kernel face witness round-off at a plane (host mm).
  const limit = growAabb(box, 1e-8);
  const outside = (p: P3) => p.x < limit.min.x || p.y < limit.min.y || p.z < limit.min.z ||
    p.x > limit.max.x || p.y > limit.max.y || p.z > limit.max.z;
  for (const p of points) {
    if (!outside(p)) continue;
    const span = segmentInterval3(p, centre, planes);
    if (!span || span[0] >= span[1]) continue;
    const t = span[0];
    if (outside(p3(p.x + (centre.x - p.x) * t, p.y + (centre.y - p.y) * t, p.z + (centre.z - p.z) * t))) return true;
  }
  return false;
}

// Any point inside a closed solid has a face above it. Clip the triangles
// to the entire piece's vertical prism, without insetting for tolerance.
// Even boundary contact leaves containment uncertain. A centre sample
// alone could miss a leg of an L or one port of a fitting.
function missesPlan(min: P3, max: P3, xyz: readonly number[]): boolean {
  const planes = [
    { normal: p3(1,0,0), constant: -min.x }, { normal: p3(-1,0,0), constant: max.x },
    { normal: p3(0,1,0), constant: -min.y }, { normal: p3(0,-1,0), constant: max.y },
  ];
  for (let i = 0; i < xyz.length; i += 9) {
    const a = pointAt(xyz, i), b = pointAt(xyz, i + 3), c = pointAt(xyz, i + 6);
    if (!a || !b || !c) return false;
    if (Math.max(a.x,b.x,c.x) < min.x || Math.min(a.x,b.x,c.x) > max.x ||
        Math.max(a.y,b.y,c.y) < min.y || Math.min(a.y,b.y,c.y) > max.y) continue;
    if (clippedFaceContact([a,b,c], planes)) return false;
  }
  return true;
}

// Only rule out containment when the occurrence is a closed shell.
// An open subset of valid triangles can miss the zone. Require one reverse
// edge per edge, without snapping cracks shut, and the exact indexed bounds.
// Cache by the immutable occurrence so many zones can share the same roof.
const closedBounds = new WeakMap<readonly number[], Aabb | null>();
function shellBounds(xyz: readonly number[]): Aabb | null {
  const edges = new Map<string, P3>();
  const points: P3[] = [];
  const vertex = (p: P3) => `${p.x},${p.y},${p.z}`;
  for (let i = 0; i < xyz.length; i += 9) {
    const a = pointAt(xyz, i), b = pointAt(xyz, i + 3), c = pointAt(xyz, i + 6);
    if (!a || !b || !c) return null;
    const normal = triangleNormal(a, b, c);
    if (!normal) return null;
    for (const [from, to] of [[a, b], [b, c], [c, a]] as const) {
      const edge = `${vertex(from)}|${vertex(to)}`;
      if (edges.has(edge)) return null;
      edges.set(edge, normal);
    }
    points.push(a, b, c);
  }
  for (const [edge, normal] of edges) {
    const [a, b] = edge.split("|");
    const adjacent = edges.get(`${b}|${a}`);
    // Reversed copies and double-sided sheets also pair every edge.
    // Faces folded flat onto one another give no evidence of a solid.
    if (!adjacent || dot(normal, adjacent) <= -1 + 1e-9) return null;
  }
  return aabbOfPoints(points);
}

function matchesShell(box: Aabb, xyz: readonly number[]): boolean {
  let bounds = closedBounds.get(xyz);
  if (bounds === undefined) {
    bounds = shellBounds(xyz);
    closedBounds.set(xyz, bounds);
  }
  return bounds !== null && (["x", "y", "z"] as const).every(axis =>
    bounds.min[axis] === box.min[axis] && bounds.max[axis] === box.max[axis]);
}

/** The zone is already inset by the clearance tolerance. A face crossing,
 * possible containment, or incomplete evidence leaves the review in place. */
export function linkedClearanceMiss(zone: Convex, box: Aabb, xyz: readonly number[]): boolean {
  if (linkedFaceCrossing([zone], box, xyz, 0, "zone") !== null) return false;
  return matchesShell(box, xyz);
}
