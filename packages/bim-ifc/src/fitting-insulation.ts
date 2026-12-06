import { dot3, len3, ringPoint, scale3, sub3, unit3, type FittingBody, type FittingMesh, type Ring, type RunFitting, type RunPoint } from "@permitzip/bim-kernel";

const cross = (a: RunPoint, b: RunPoint): RunPoint => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const finite = (p: RunPoint): boolean => [p.x, p.y, p.z].every(Number.isFinite);
const EPS_MM = 1e-6;
const sameLength = (a: number, b: number): boolean => Math.abs(a - b) <= EPS_MM;

/**
 * Shell on a constant-section, smooth circular duct elbow. The host's own
 * section stays put: wrap grows outside it, liner shrinks the opening. Use
 * the native arc's station frames (including vertical turns), never offset
 * its arbitrary triangles. Other fitting shapes need their own construction.
 */
export function fittingInsulationMesh(fitting: RunFitting, body: FittingBody): FittingMesh | null {
  const insulation = fitting.insulation;
  if (!insulation || fitting.domain !== "duct" || fitting.fittingType !== "elbow" || body.family?.geometry !== "radius_elbow"
      || body.tubes.length !== 1 || body.plates.length !== 0 || fitting.ports.length !== 2) return null;
  const { thicknessMm: t, kind } = insulation;
  const tube = body.tubes[0];
  const radius = body.radiusMm;
  if (!tube || tube.faceted || !Number.isFinite(t) || t <= EPS_MM || (kind !== "wrap" && kind !== "liner")
      || radius === undefined || !Number.isFinite(radius) || radius <= EPS_MM) return null;
  const { rings } = tube;
  const first = rings[0], mid = rings[Math.floor(rings.length / 2)], last = rings[rings.length - 1];
  if (!first || !mid || !last || rings.length < 3 || !(first.shape === "rect" || first.shape === "round")) return null;
  const a0 = len3(first.a), b0 = len3(first.b);
  if (!Number.isFinite(a0) || !Number.isFinite(b0) || (first.shape === "round" && !sameLength(a0, b0))
      || fitting.ports.some(({ size }) => first.shape === "rect"
        ? size?.shape !== "rect" || size.openWallMm !== undefined || !sameLength(size.width / 2, a0) || !sameLength(size.height / 2, b0)
        : size?.shape !== "round" || !sameLength(size.diameter / 2, a0))) return null;

  const planeNormal = unit3(cross(sub3(mid.center, first.center), sub3(last.center, first.center)));
  if (!finite(planeNormal) || len3(planeNormal) < 0.5) return null;
  const n = first.shape === "rect" ? 4 : 32;
  const outerA = a0 + (kind === "wrap" ? t : 0), outerB = b0 + (kind === "wrap" ? t : 0);
  const innerA = a0 - (kind === "liner" ? t : 0), innerB = b0 - (kind === "liner" ? t : 0);
  if (innerA <= EPS_MM || innerB <= EPS_MM) return null;
  const positions: number[] = [];
  const indices: number[] = [];
  const corners = new Set<string>();
  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i];
    const neighbour = i + 1 < rings.length ? rings[i + 1] : rings[i - 1];
    if (!ring || !neighbour || !finite(ring.center) || !finite(ring.a) || !finite(ring.b) || ring.shape !== first.shape
        || !sameLength(len3(ring.a), a0) || !sameLength(len3(ring.b), b0)) return null;
    const a = unit3(ring.a), b = unit3(ring.b);
    if (Math.abs(dot3(a, b)) > 1e-6) return null;
    const tangent = cross(a, b);
    const along = i + 1 < rings.length ? sub3(neighbour.center, ring.center) : sub3(ring.center, neighbour.center);
    if (Math.abs(dot3(tangent, planeNormal)) > 1e-6 || dot3(tangent, along) <= EPS_MM) return null;
    const radial = cross(planeNormal, tangent);
    const radialReach = first.shape === "round" ? outerA : Math.abs(dot3(radial, a)) * outerA + Math.abs(dot3(radial, b)) * outerB;
    // At or beyond the centre of curvature, neighbouring sections pinch or cross on the inside of the turn.
    if (radialReach >= radius - EPS_MM) return null;
    const sections: Ring[] = [
      { ...ring, a: scale3(a, outerA), b: scale3(b, outerB) },
      { ...ring, a: scale3(a, innerA), b: scale3(b, innerB) },
    ];
    for (const section of sections) for (let j = 0; j < n; j++) {
      const p = ringPoint(section, 2 * Math.PI * j / n + (first.shape === "rect" ? Math.PI / 4 : 0));
      // The IFC writer rounds local corners to 0.01 mm. Do not mark the result closed if that merges any corners.
      const local = sub3(p, fitting.position);
      if (!finite(local)) return null;
      const key = [local.x, local.y, local.z].map((v) => Math.round(v * 100)).join(",");
      if (corners.has(key)) return null;
      corners.add(key);
      positions.push(local.x, local.y, local.z);
    }
  }

  const o = (i: number, j: number) => i * 2 * n + (j % n);
  const w = (i: number, j: number) => o(i, j) + n;
  for (let i = 0; i + 1 < rings.length; i++) for (let j = 0; j < n; j++) {
    indices.push(o(i, j), o(i, j + 1), o(i + 1, j + 1), o(i, j), o(i + 1, j + 1), o(i + 1, j));
    indices.push(w(i, j), w(i + 1, j + 1), w(i, j + 1), w(i, j), w(i + 1, j), w(i + 1, j + 1));
  }
  const end = rings.length - 1;
  for (let j = 0; j < n; j++) {
    indices.push(o(0, j), w(0, j), w(0, j + 1), o(0, j), w(0, j + 1), o(0, j + 1));
    indices.push(o(end, j), w(end, j + 1), w(end, j), o(end, j), o(end, j + 1), w(end, j + 1));
  }
  const point = (index: number): RunPoint => {
    const rounded = (axis: number) => Math.round((positions[3 * index + axis] ?? NaN) * 100);
    return { x: rounded(0), y: rounded(1), z: rounded(2) };
  };
  for (let i = 0; i < indices.length; i += 3) {
    const a = point(indices[i] ?? -1), b = point(indices[i + 1] ?? -1), c = point(indices[i + 2] ?? -1);
    if (len3(cross(sub3(b, a), sub3(c, a))) === 0) return null;
  }
  return { positions, indices };
}
