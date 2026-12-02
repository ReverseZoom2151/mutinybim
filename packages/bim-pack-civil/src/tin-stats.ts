import type { Vec2 } from "@permitzip/bim-kernel";
import { to } from "@permitzip/bim-units";
import type { GradingSurface } from "./surfaces";

// Pure TIN reads shared by the grading surface and its contour linework.
export interface PointMm {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface GradingSurfaceStats {
  readonly vertexCount: number;
  readonly faceCount: number;
  readonly planAreaM2: number;
  readonly minElevationMm: number;
  readonly maxElevationMm: number;
  readonly centroidMm: Vec2;
}

export function surfacePointsMm(surface: GradingSurface): PointMm[] {
  return surface.points.map((p) => ({
    x: to(p.easting, "mm"),
    y: to(p.northing, "mm"),
    z: to(p.elevation, "mm"),
  }));
}

/** Plan area, elevation bounds, counts and centroid of a decoded grading surface. */
export function gradingSurfaceStats(surface: GradingSurface): GradingSurfaceStats | null {
  const pts = surfacePointsMm(surface);
  if (pts.length === 0) return null;
  let east = 0;
  let north = 0;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of pts) {
    east += p.x;
    north += p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  let areaMm2 = 0;
  for (const f of surface.faces) {
    const a = pts[f.a];
    const b = pts[f.b];
    const c = pts[f.c];
    if (!a || !b || !c) continue;
    areaMm2 += Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
  }
  return {
    vertexCount: pts.length,
    faceCount: surface.faces.length,
    planAreaM2: areaMm2 / 1_000_000,
    minElevationMm: minZ,
    maxElevationMm: maxZ,
    centroidMm: { x: east / pts.length, y: north / pts.length },
  };
}
