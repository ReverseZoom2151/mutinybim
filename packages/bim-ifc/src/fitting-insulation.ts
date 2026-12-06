import { add3, dot3, hostedPoints, len3, ringPoint, scale3, sub3, unit3, type FittingBody, type FittingMesh, type Ring, type RunFitting, type RunPoint, type RunSegment } from "@permitzip/bim-kernel";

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
export function fittingInsulationMesh(fitting: RunFitting, body: FittingBody, host?: RunSegment): FittingMesh | null {
  if (body.family?.geometry === "conical_tap") return conicalTapShell(fitting, body, host);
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
  const outerA = a0 + (kind === "wrap" ? t : 0), outerB = b0 + (kind === "wrap" ? t : 0);
  const innerA = a0 - (kind === "liner" ? t : 0), innerB = b0 - (kind === "liner" ? t : 0);
  if (innerA <= EPS_MM || innerB <= EPS_MM) return null;
  const sections: [Ring, Ring][] = [];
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
    sections.push([
      { ...ring, a: scale3(a, outerA), b: scale3(b, outerB) },
      { ...ring, a: scale3(a, innerA), b: scale3(b, innerB) },
    ]);
  }
  return shellMesh(fitting.position, sections, first.shape === "rect");
}

/** Make a single closed annular shell. Outer and inner stations may have different axial locations. */
function shellMesh(origin: RunPoint, sections: readonly (readonly [Ring, Ring])[], rect: boolean): FittingMesh | null {
  const n = rect ? 4 : 32;
  const positions: number[] = [];
  const indices: number[] = [];
  const corners = new Set<string>();
  for (const pair of sections) {
    for (const section of pair) for (let j = 0; j < n; j++) {
      const p = ringPoint(section, 2 * Math.PI * j / n + (rect ? Math.PI / 4 : 0));
      // The IFC writer rounds local corners to 0.01 mm. Do not mark the result closed if that merges any corners.
      const local = sub3(p, origin);
      if (!finite(local)) return null;
      const key = [local.x, local.y, local.z].map((v) => Math.round(v * 100)).join(",");
      if (corners.has(key)) return null;
      corners.add(key);
      positions.push(local.x, local.y, local.z);
    }
  }

  const o = (i: number, j: number) => i * 2 * n + (j % n);
  const w = (i: number, j: number) => o(i, j) + n;
  for (let i = 0; i + 1 < sections.length; i++) for (let j = 0; j < n; j++) {
    indices.push(o(i, j), o(i, j + 1), o(i + 1, j + 1), o(i, j), o(i + 1, j + 1), o(i + 1, j));
    indices.push(w(i, j), w(i + 1, j + 1), w(i, j + 1), w(i, j), w(i + 1, j), w(i + 1, j + 1));
  }
  const end = sections.length - 1;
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

/**
 * A flat rectangular trunk can close the space on one side of the tap's
 * inlet plane. Only accept that plane when the stored link, face and native
 * loft agree, and the complete inlet lies inside the supporting face.
 */
function clearTapMouth(fitting: RunFitting, host: RunSegment, center: RunPoint, outward: RunPoint, radius: number): boolean {
  const attachment = fitting.host;
  if (!attachment || attachment.segmentId !== host.id || host.domain !== "duct" || host.flex
      || host.size?.shape !== "rect" || host.size.openWallMm !== undefined || host.insulation?.kind === "wrap"
      || host.levelId !== fitting.levelId || host.systemId !== fitting.systemId
      || !Array.isArray(host.branches) || !host.branches.includes(fitting.id)) return false;
  const span = sub3(host.end, host.start);
  const length = len3(span);
  if (!finite(span) || Math.abs(span.z) > EPS_MM || length <= EPS_MM
      || !Number.isFinite(host.size.width) || !Number.isFinite(host.size.height)
      || !(host.size.width > 0) || !(host.size.height > 0)) return false;
  if (attachment.side !== 1 && attachment.side !== -1) return false;
  if (attachment.face !== undefined && attachment.face !== "top" && attachment.face !== "bottom") return false;
  const authored = hostedPoints(host, attachment.s, attachment.side, attachment.dir, attachment.face, attachment.t);
  if (!finite(authored.branch) || len3(sub3(authored.branch, center)) > EPS_MM || len3(sub3(authored.outward, outward)) > EPS_MM) return false;
  const u = unit3(span), side = { x: -u.y, y: u.x, z: 0 };
  const top = Math.abs(outward.z) > 0.5;
  const across = top ? side : { x: 0, y: 0, z: 1 };
  const depth = top ? host.size.height / 2 : host.size.width / 2;
  const halfFace = top ? host.size.width / 2 : host.size.height / 2;
  const relative = sub3(center, host.start);
  const at = dot3(relative, u);
  // Keep the entire mouth on the flat face and the shell strictly outward of
  // its plane. Do not invent a cutout in a trunk's continuous outside wrap.
  return Math.abs(dot3(relative, outward) - depth) <= EPS_MM
    && Math.abs(dot3(relative, across)) + radius <= halfFace - EPS_MM
    && at - radius >= EPS_MM && at + radius <= length - EPS_MM;
}

/** Exact piecewise circular loft for the native straight-axis cone and cylinder. */
function conicalTapShell(fitting: RunFitting, body: FittingBody, host?: RunSegment): FittingMesh | null {
  const insulation = fitting.insulation;
  if (!insulation || !host || fitting.fittingType !== "tap" || fitting.domain !== "duct"
      || fitting.ports.length !== 1 || body.tubes.length !== 1 || body.plates.length !== 0) return null;
  const { thicknessMm: t, kind } = insulation;
  const tube = body.tubes[0], port = fitting.ports[0];
  if (!port || port.size?.shape !== "round" || !tube?.faceted || tube.rings.length !== 3
      || !Number.isFinite(t) || t <= EPS_MM || (kind !== "wrap" && kind !== "liner")) return null;
  const [first, mid, last] = tube.rings;
  if (!first || !mid || !last || !finite(first.center) || !finite(port.direction) || !finite(port.position)
      || len3(sub3(first.center, port.position)) > EPS_MM) return null;
  const outward = unit3(port.direction), width = unit3(first.a), height = unit3(first.b);
  if (!finite(width) || !finite(height) || Math.abs(dot3(width, height)) > EPS_MM
      || len3(sub3(cross(width, height), outward)) > EPS_MM) return null;
  const station = (r: Ring) => dot3(sub3(r.center, first.center), outward);
  for (const r of [first, mid, last]) {
    const delta = sub3(r.center, first.center);
    if (r.shape !== "round" || !finite(delta) || !finite(r.a) || !finite(r.b)
        || !sameLength(len3(r.a), len3(r.b))
        || len3(sub3(delta, scale3(outward, station(r)))) > EPS_MM
        || len3(sub3(unit3(r.a), width)) > EPS_MM || len3(sub3(unit3(r.b), height)) > EPS_MM) return null;
  }
  const joinAt = station(mid), endAt = station(last), mouthRadius = len3(first.a), outletRadius = len3(last.a);
  if (joinAt <= EPS_MM || endAt - joinAt <= EPS_MM || mouthRadius - outletRadius <= EPS_MM
      || !sameLength(len3(mid.a), outletRadius) || !sameLength(port.size.diameter / 2, outletRadius)) return null;

  // In the axial section r(z) has slope m on the cone. Offset its line by
  // normal distance t, not radial distance t: its intercept moves by
  // t * sqrt(1 + m²). The shifted cone and cylinder meet at a new station.
  const m = (outletRadius - mouthRadius) / joinAt;
  const offset = kind === "wrap" ? t : -t;
  const shift = offset * Math.hypot(1, m);
  const raisedMouth = mouthRadius + shift, raisedOutlet = outletRadius + offset;
  const offsetJoin = joinAt + (offset - shift) / m;
  if (raisedMouth <= EPS_MM || raisedOutlet <= EPS_MM || offsetJoin <= EPS_MM || endAt - offsetJoin <= EPS_MM
      || !clearTapMouth(fitting, host, first.center, outward, Math.max(mouthRadius, raisedMouth))) return null;

  const ring = (z: number, radius: number): Ring => ({
    shape: "round", center: add3(first.center, scale3(outward, z)), a: scale3(width, radius), b: scale3(height, radius),
  });
  const shifted = [ring(0, raisedMouth), ring(offsetJoin, raisedOutlet), ring(endAt, raisedOutlet)] as const;
  return shellMesh(fitting.position, [first, mid, last].map((r, i) => kind === "wrap" ? [shifted[i]!, r] : [r, shifted[i]!]), false);
}
