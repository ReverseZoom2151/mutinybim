import { to } from "@permitzip/bim-units";
import {
  slopeArrowPrimitives,
  spotElevationPrimitives,
  type BimElement,
  type PlanGraphic,
  type Primitive,
  type Vec2,
} from "@permitzip/bim-kernel";
import { readFeatureLines, resolveFeatureLinePoints, type FeatureLine, type ResolvedFeatureLinePoint } from "./feature-lines";
import { gradingSurfaceQuery, gradingSurfaceStats, readGradingSurfaces, type GradingSurface, type TinFace } from "./surfaces";

/**
 * Production major/minor contour extraction (no elevation-line cap, chained &
 * smoothed polylines, tangent-aligned inline labels) and live grading spot /
 * drainage slope-arrow annotation generation backed by kernel survey primitives.
 */

const FT_MM = 304.8;
const M_MM = 1000;

export interface GradingContourOptions {
  /** Minor contour elevation step in mm (default 1 ft = 304.8 mm imperial, 0.25 m = 250 mm metric). */
  readonly minorIntervalMm?: number;
  /** Number of minor intervals per major index contour (default 5 imperial -> 5 ft, 4 metric -> 1.0 m). */
  readonly majorEvery?: number;
  /** Emit tangent-aligned inline elevation labels along contours (default true). */
  readonly includeLabels?: boolean;
  /** Emit outer TIN boundary outline (default true). */
  readonly includeBoundary?: boolean;
  /** Chaikin smoothing passes on chained contour polylines (default 1, 0 disables smoothing). */
  readonly smoothPasses?: number;
  /** Target spacing between repeated labels on long contour chains in model mm (default 25,000 mm). */
  readonly labelSpacingMm?: number;
  /** Minimum contour chain length in model mm required before placing a label (default 1,500 mm). */
  readonly minLabelChainLengthMm?: number;
  /** Label only major contours when true; default false (labels majors and sufficiently long minors). */
  readonly labelMajorsOnly?: boolean;
}

export interface GradingContourChain {
  readonly elevationMm: number;
  readonly isMajor: boolean;
  readonly label: string;
  readonly points: readonly Vec2[];
  readonly closed: boolean;
  readonly lengthMm: number;
}

export interface GradingAnnotationOptions {
  /** Proposed grading surface element id; defaults to the first proposed surface in the model. */
  readonly surfaceId?: string;
  /** Include live spot elevation markers (`TC`/`BC`, `EP`, `FFE`, `HP`/`LP`, `TW`/`BW`). Default true. */
  readonly includeSpots?: boolean;
  /** Include drainage slope arrows from feature lines and proposed TIN. Default true. */
  readonly includeSlopeArrows?: boolean;
  /** Grid spacing (mm) for sampling proposed TIN drainage slope arrows (default 10,000 mm). */
  readonly slopeSampleSpacingMm?: number;
  /** Drawing scale denominator passed to kernel primitive builders (default 240 for 1" = 20'). */
  readonly scale?: number;
  /** Display unit for elevation text ("ft" | "m"); defaults to the proposed surface's unit system. */
  readonly unit?: "ft" | "m";
  /** Slope label format ("percent" | "ratio"); default "percent". */
  readonly slopeFormat?: "percent" | "ratio";
  /** Optional model-to-paper transform forwarded to `spotElevationPrimitives` / `slopeArrowPrimitives`. */
  readonly toPaper?: (p: Vec2) => Vec2;
}

export interface GradingSpotAnnotation {
  readonly at: Vec2;
  readonly elevationMm: number;
  readonly prefix: string;
  readonly secondaryElevationMm?: number;
  readonly secondaryPrefix?: string;
  readonly sourceElementId: string;
  readonly label: string;
}

export interface GradingSlopeAnnotation {
  readonly from: Vec2;
  readonly to: Vec2;
  readonly startElevMm: number;
  readonly endElevMm: number;
  readonly slopePct: number;
  readonly sourceElementId: string;
}

export interface GradingAnnotationsResult {
  readonly spots: readonly GradingSpotAnnotation[];
  readonly slopeArrows: readonly GradingSlopeAnnotation[];
  readonly planGraphics: readonly PlanGraphic[];
  readonly primitives: readonly Primitive[];
}

interface PointMm {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

function surfacePointsMm(surface: GradingSurface): PointMm[] {
  return surface.points.map((p) => ({
    x: to(p.easting, "mm"),
    y: to(p.northing, "mm"),
    z: to(p.elevation, "mm"),
  }));
}

function isImperialSurface(surface: GradingSurface): boolean {
  return surface.linearUnit === "ft" || surface.linearUnit === "in";
}

function formatContourLabel(zMm: number, imperial: boolean, isExisting: boolean): string {
  const prefix = isExisting ? "EG" : "FG";
  if (imperial) {
    const feet = zMm / FT_MM;
    const rounded = Math.abs(feet - Math.round(feet)) < 0.01 ? String(Math.round(feet)) : feet.toFixed(1);
    return `${prefix} ${rounded}'`;
  }
  const metres = zMm / M_MM;
  const rounded = Math.abs(metres - Math.round(metres)) < 0.005 ? metres.toFixed(1) : metres.toFixed(2);
  return `${prefix} ${rounded}m`;
}

function uprightRotationDeg(dx: number, dy: number): number {
  let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  deg = ((((deg + 180) % 360) + 360) % 360) - 180;
  if (deg > 90) deg -= 180;
  if (deg <= -90) deg += 180;
  return deg;
}

function contourLevelSegments(pts: readonly PointMm[], faces: readonly TinFace[], zLevel: number): [Vec2, Vec2][] {
  const out: [Vec2, Vec2][] = [];
  const interp = (p: PointMm, q: PointMm): Vec2 | null => {
    const dp = p.z - zLevel;
    const dq = q.z - zLevel;
    if ((dp > 0 && dq > 0) || (dp < 0 && dq < 0)) return null;
    const denom = q.z - p.z;
    if (Math.abs(denom) < 1e-6) return null;
    const t = (zLevel - p.z) / denom;
    if (t < 0 || t > 1) return null;
    return { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) };
  };
  for (const f of faces) {
    const a = pts[f.a];
    const b = pts[f.b];
    const c = pts[f.c];
    if (!a || !b || !c) continue;
    const hits: Vec2[] = [];
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      const h = interp(p, q);
      if (h && !hits.some((prev) => Math.hypot(prev.x - h.x, prev.y - h.y) < 1e-2)) hits.push(h);
    }
    if (hits.length === 2 && hits[0] && hits[1]) {
      out.push([hits[0], hits[1]]);
    }
  }
  return out;
}

function ptKey(p: Vec2): string {
  // 1 mm quantization for segment chaining.
  return `${Math.round(p.x)}:${Math.round(p.y)}`;
}

function chainContourSegments(segments: readonly [Vec2, Vec2][]): { readonly points: Vec2[]; readonly closed: boolean }[] {
  if (segments.length === 0) return [];
  const adj = new Map<string, number[]>();
  const addAdj = (k: string, idx: number): void => {
    const list = adj.get(k);
    if (list) list.push(idx);
    else adj.set(k, [idx]);
  };

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    addAdj(ptKey(seg[0]), i);
    addAdj(ptKey(seg[1]), i);
  }

  const used = new Uint8Array(segments.length);
  const chains: { readonly points: Vec2[]; readonly closed: boolean }[] = [];

  const nextFrom = (endPt: Vec2): { readonly segIdx: number; readonly nextPt: Vec2 } | null => {
    const candidates = adj.get(ptKey(endPt));
    if (!candidates) return null;
    for (const idx of candidates) {
      if (used[idx]) continue;
      const seg = segments[idx]!;
      const d0 = Math.hypot(seg[0].x - endPt.x, seg[0].y - endPt.y);
      const d1 = Math.hypot(seg[1].x - endPt.x, seg[1].y - endPt.y);
      if (d0 <= 2) return { segIdx: idx, nextPt: seg[1] };
      if (d1 <= 2) return { segIdx: idx, nextPt: seg[0] };
    }
    return null;
  };

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const seed = segments[i]!;
    const pts: Vec2[] = [seed[0], seed[1]];

    // Extend forward from tail.
    for (;;) {
      const tail = pts[pts.length - 1]!;
      const step = nextFrom(tail);
      if (!step) break;
      used[step.segIdx] = 1;
      pts.push(step.nextPt);
    }

    // Extend backward from head.
    const prefix: Vec2[] = [];
    let head = pts[0]!;
    for (;;) {
      const step = nextFrom(head);
      if (!step) break;
      used[step.segIdx] = 1;
      prefix.push(step.nextPt);
      head = step.nextPt;
    }

    const full = prefix.length > 0 ? [...prefix.reverse(), ...pts] : pts;
    const first = full[0]!;
    const last = full[full.length - 1]!;
    const closed = full.length >= 4 && Math.hypot(first.x - last.x, first.y - last.y) <= 2;
    if (closed) full.pop();
    chains.push({ points: full, closed });
  }

  return chains;
}

function chaikinSmooth(points: readonly Vec2[], closed: boolean, passes: number): Vec2[] {
  if (passes <= 0 || points.length < 3) return [...points];
  let curr = [...points];
  for (let pass = 0; pass < passes; pass++) {
    const next: Vec2[] = [];
    const n = curr.length;
    if (closed) {
      for (let i = 0; i < n; i++) {
        const a = curr[i]!;
        const b = curr[(i + 1) % n]!;
        next.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y });
        next.push({ x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
      }
    } else {
      next.push(curr[0]!);
      for (let i = 0; i < n - 1; i++) {
        const a = curr[i]!;
        const b = curr[i + 1]!;
        next.push({ x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y });
        next.push({ x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y });
      }
      next.push(curr[n - 1]!);
    }
    curr = next;
  }
  return curr;
}

function polylineLength(points: readonly Vec2[], closed: boolean): number {
  if (points.length < 2) return 0;
  let total = 0;
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

function pointAndTangentAtDistance(
  points: readonly Vec2[],
  closed: boolean,
  targetDist: number,
): { readonly at: Vec2; readonly rotationDeg: number } | null {
  if (points.length < 2) return null;
  const count = closed ? points.length : points.length - 1;
  let acc = 0;
  for (let i = 0; i < count; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    if (acc + len >= targetDist || i === count - 1) {
      const t = Math.max(0, Math.min(1, (targetDist - acc) / len));
      return {
        at: { x: a.x + t * dx, y: a.y + t * dy },
        rotationDeg: uprightRotationDeg(dx, dy),
      };
    }
    acc += len;
  }
  return null;
}

function boundaryEdgesOfSurface(pts: readonly PointMm[], faces: readonly TinFace[]): [Vec2, Vec2][] {
  const counts = new Map<string, { readonly a: number; readonly b: number; count: number }>();
  const addEdge = (u: number, v: number): void => {
    const lo = Math.min(u, v);
    const hi = Math.max(u, v);
    const key = `${lo}:${hi}`;
    const hit = counts.get(key);
    if (hit) hit.count += 1;
    else counts.set(key, { a: lo, b: hi, count: 1 });
  };
  for (const f of faces) {
    addEdge(f.a, f.b);
    addEdge(f.b, f.c);
    addEdge(f.c, f.a);
  }
  const out: [Vec2, Vec2][] = [];
  for (const e of counts.values()) {
    if (e.count !== 1) continue;
    const a = pts[e.a];
    const b = pts[e.b];
    if (a && b) out.push([{ x: a.x, y: a.y }, { x: b.x, y: b.y }]);
  }
  return out;
}

/**
 * Extract all major and minor smoothed contour chains from a `GradingSurface`
 * with NO 24-line truncation cap.
 */
export function extractGradingContourChains(
  surface: GradingSurface,
  options?: GradingContourOptions,
): readonly GradingContourChain[] {
  const stats = gradingSurfaceStats(surface);
  if (!stats) return [];
  const imperial = isImperialSurface(surface);
  const minorIntervalMm = options?.minorIntervalMm ?? (imperial ? FT_MM : 250);
  if (!Number.isFinite(minorIntervalMm) || minorIntervalMm <= 1e-3) return [];
  const majorEvery = Math.max(1, Math.round(options?.majorEvery ?? (imperial ? 5 : 4)));
  const smoothPasses = Math.max(0, Math.min(3, Math.round(options?.smoothPasses ?? 1)));

  const pts = surfacePointsMm(surface);
  const isExisting = surface.role === "existing";

  const firstIdx = Math.ceil((stats.minElevationMm + 1e-3) / minorIntervalMm);
  const lastIdx = Math.floor((stats.maxElevationMm - 1e-3) / minorIntervalMm);
  if (lastIdx < firstIdx) return [];

  const chains: GradingContourChain[] = [];
  for (let idx = firstIdx; idx <= lastIdx; idx++) {
    const zMm = idx * minorIntervalMm;
    const isMajor = ((idx % majorEvery) + majorEvery) % majorEvery === 0;
    const segs = contourLevelSegments(pts, surface.faces, zMm);
    if (segs.length === 0) continue;
    const rawChains = chainContourSegments(segs);
    const label = formatContourLabel(zMm, imperial, isExisting);
    for (const raw of rawChains) {
      const smoothed = chaikinSmooth(raw.points, raw.closed, smoothPasses);
      const len = polylineLength(smoothed, raw.closed);
      if (len < 1e-3) continue;
      chains.push({
        elevationMm: zMm,
        isMajor,
        label,
        points: smoothed,
        closed: raw.closed,
        lengthMm: len,
      });
    }
  }
  return chains;
}

/**
 * Production major/minor contour `PlanGraphic[]` renderer with NO 24-line cap,
 * distinct major (`medium`) vs minor (`thin`) pens, halftone dashed EG vs solid FG,
 * and tangent-aligned inline elevation labels along smoothed contour chains.
 */
export function extractGradingContours(
  surface: GradingSurface,
  options?: GradingContourOptions,
): readonly PlanGraphic[] {
  const pts = surfacePointsMm(surface);
  if (pts.length === 0 || surface.faces.length === 0) return [];
  const isExisting = surface.role === "existing";
  const includeBoundary = options?.includeBoundary !== false;
  const includeLabels = options?.includeLabels !== false;
  const labelMajorsOnly = options?.labelMajorsOnly === true;
  const labelSpacingMm = Math.max(2000, options?.labelSpacingMm ?? 25_000);
  const minLabelChainLengthMm = Math.max(100, options?.minLabelChainLengthMm ?? 1500);

  const graphics: PlanGraphic[] = [];

  if (includeBoundary) {
    for (const [a, b] of boundaryEdgesOfSurface(pts, surface.faces)) {
      graphics.push({
        form: "line",
        a,
        b,
        pen: isExisting ? "thin" : "medium",
        ...(isExisting ? { dash: "dashed", tone: "halftone" as const } : {}),
      });
    }
  }

  const chains = extractGradingContourChains(surface, options);
  for (const chain of chains) {
    graphics.push({
      form: "polyline",
      points: chain.points,
      closed: chain.closed,
      pen: chain.isMajor ? "medium" : "thin",
      ...(isExisting ? { dash: "dashed", tone: "halftone" as const } : {}),
    });

    if (!includeLabels) continue;
    if (labelMajorsOnly && !chain.isMajor) continue;
    if (chain.lengthMm < minLabelChainLengthMm) continue;

    const labelCount = Math.max(1, Math.floor(chain.lengthMm / labelSpacingMm));
    const step = chain.lengthMm / labelCount;
    for (let k = 0; k < labelCount; k++) {
      const dist = (k + 0.5) * step;
      const sample = pointAndTangentAtDistance(chain.points, chain.closed, dist);
      if (!sample) continue;
      graphics.push({
        form: "text",
        at: sample.at,
        text: chain.label,
        heightMm: chain.isMajor ? 2.0 : 1.6,
        rotationDeg: sample.rotationDeg,
        anchor: "middle",
        ...(chain.isMajor ? { bold: true } : {}),
      });
    }
  }

  return graphics;
}

function defaultSpotPrefix(role: FeatureLine["role"], vertexLabel: string | undefined): string {
  if (vertexLabel && vertexLabel.trim() !== "") return vertexLabel.trim();
  switch (role) {
    case "building_pad":
      return "FFE";
    case "curb_top":
      return "TC";
    case "curb_bottom":
      return "BC";
    case "gutter":
      return "G";
    case "sidewalk":
      return "EP";
    case "swale":
      return "SW";
    case "retaining_wall_top":
      return "TW";
    case "retaining_wall_bottom":
      return "BW";
    case "daylight":
      return "DL";
    case "ada_route":
    case "ada_stall":
    case "ada_ramp":
      return "ADA";
    case "breakline":
    case "parcel_boundary":
      return "EG";
  }
}

function formatElevText(elevMm: number, unit: "ft" | "m"): string {
  return (unit === "m" ? elevMm / M_MM : elevMm / FT_MM).toFixed(2);
}

function findNearbyVertex(
  candidates: readonly { readonly line: FeatureLine; readonly pts: readonly ResolvedFeatureLinePoint[] }[],
  at: Vec2,
  maxDistMm: number,
): { readonly elevMm: number; readonly prefix: string; readonly key: string } | null {
  let bestDist = maxDistMm;
  let best: { readonly elevMm: number; readonly prefix: string; readonly key: string } | null = null;
  for (const c of candidates) {
    for (const p of c.pts) {
      const d = Math.hypot(p.xMm - at.x, p.yMm - at.y);
      if (d <= bestDist) {
        bestDist = d;
        best = {
          elevMm: p.elevationMm,
          prefix: defaultSpotPrefix(c.line.role, p.label),
          key: `${c.line.id}:${p.index}`,
        };
      }
    }
  }
  return best;
}

function planGraphicsForSpot(spot: GradingSpotAnnotation, scale: number): PlanGraphic[] {
  const r = 1.5 * scale;
  return [
    { form: "line", a: { x: spot.at.x - r, y: spot.at.y }, b: { x: spot.at.x + r, y: spot.at.y }, pen: "thin" },
    { form: "line", a: { x: spot.at.x, y: spot.at.y - r }, b: { x: spot.at.x, y: spot.at.y + r }, pen: "thin" },
    {
      form: "text",
      at: { x: spot.at.x + 2.2 * scale, y: spot.at.y + 0.6 * scale },
      text: spot.label,
      heightMm: 2.0,
      rotationDeg: 0,
      anchor: "start",
    },
  ];
}

function planGraphicsForSlopeArrow(arrow: GradingSlopeAnnotation, scale: number, format: "percent" | "ratio"): PlanGraphic[] {
  const dx = arrow.to.x - arrow.from.x;
  const dy = arrow.to.y - arrow.from.y;
  const distMm = Math.hypot(dx, dy);
  if (distMm < 1e-6) return [];
  const tail = arrow.startElevMm >= arrow.endElevMm ? arrow.from : arrow.to;
  const tip = arrow.startElevMm >= arrow.endElevMm ? arrow.to : arrow.from;
  const ux = (tip.x - tail.x) / distMm;
  const uy = (tip.y - tail.y) / distMm;
  const nx = -uy;
  const ny = ux;
  const headLen = Math.min(distMm * 0.35, 2.4 * scale);
  const headHalfW = headLen * 0.42;
  const wingBase = { x: tip.x - ux * headLen, y: tip.y - uy * headLen };
  const wingL = { x: wingBase.x + nx * headHalfW, y: wingBase.y + ny * headHalfW };
  const wingR = { x: wingBase.x - nx * headHalfW, y: wingBase.y - ny * headHalfW };
  const mid = { x: (tail.x + tip.x) / 2, y: (tail.y + tip.y) / 2 };
  const label =
    format === "ratio"
      ? arrow.slopePct < 1e-4
        ? "FLAT"
        : `${(100 / arrow.slopePct).toFixed(1)}:1`
      : `${arrow.slopePct.toFixed(2)}%`;

  return [
    { form: "line", a: tail, b: tip, pen: "medium" },
    { form: "line", a: tip, b: wingL, pen: "medium" },
    { form: "line", a: tip, b: wingR, pen: "medium" },
    {
      form: "text",
      at: { x: mid.x + nx * (1.8 * scale), y: mid.y + ny * (1.8 * scale) },
      text: label,
      heightMm: 1.9,
      rotationDeg: uprightRotationDeg(tip.x - tail.x, tip.y - tail.y),
      anchor: "middle",
    },
  ];
}

/**
 * Extract live spot elevations (`TC`/`BC`, `EP`, `FFE`, `HP`/`LP`, `TW`/`BW`)
 * and `%` drainage slope arrows from feature lines and the proposed grading TIN
 * using `@permitzip/bim-kernel`'s `spotElevationPrimitives` and `slopeArrowPrimitives`.
 */
export function generateGradingAnnotations(
  elements: Readonly<Record<string, BimElement>>,
  options?: GradingAnnotationOptions,
): GradingAnnotationsResult {
  const includeSpots = options?.includeSpots !== false;
  const includeSlopeArrows = options?.includeSlopeArrows !== false;
  const scale = Math.max(1e-3, options?.scale ?? 240);
  const slopeFormat = options?.slopeFormat ?? "percent";
  const slopeSampleSpacingMm = Math.max(1000, options?.slopeSampleSpacingMm ?? 10_000);

  const { surfaces } = readGradingSurfaces(elements);
  const targetSurface = options?.surfaceId
    ? surfaces.find((s) => s.id === options.surfaceId)
    : (surfaces.find((s) => s.role === "proposed") ?? surfaces[0]);

  const unit: "ft" | "m" = options?.unit ?? (targetSurface && !isImperialSurface(targetSurface) ? "m" : "ft");
  const { featureLines } = readFeatureLines(elements);

  const resolvedLines = featureLines.map((line) => ({
    line,
    pts: resolveFeatureLinePoints(line, elements),
  }));

  const spots: GradingSpotAnnotation[] = [];
  const slopeArrows: GradingSlopeAnnotation[] = [];
  const planGraphics: PlanGraphic[] = [];
  const primitives: Primitive[] = [];

  if (includeSpots) {
    const curbBottomCandidates = resolvedLines.filter(
      (r) => r.line.role === "curb_bottom" || r.line.role === "gutter",
    );
    const wallBottomCandidates = resolvedLines.filter((r) => r.line.role === "retaining_wall_bottom");
    const consumedSecondary = new Set<string>();

    const emitSpot = (
      at: Vec2,
      elevationMm: number,
      prefix: string,
      sourceElementId: string,
      secondary?: { readonly elevationMm: number; readonly prefix: string },
    ): void => {
      const primaryStr = `${prefix} ${formatElevText(elevationMm, unit)}`;
      const label = secondary
        ? `${primaryStr} / ${secondary.prefix} ${formatElevText(secondary.elevationMm, unit)}`
        : primaryStr;
      const spot: GradingSpotAnnotation = {
        at,
        elevationMm,
        prefix,
        ...(secondary !== undefined
          ? { secondaryElevationMm: secondary.elevationMm, secondaryPrefix: secondary.prefix }
          : {}),
        sourceElementId,
        label,
      };
      spots.push(spot);
      primitives.push(
        ...spotElevationPrimitives({
          at,
          elevationMm,
          prefix,
          ...(secondary !== undefined
            ? { secondaryElevationMm: secondary.elevationMm, secondaryPrefix: secondary.prefix }
            : {}),
          unit,
          scale,
          ...(options?.toPaper ? { toPaper: options.toPaper } : {}),
        }),
      );
      planGraphics.push(...planGraphicsForSpot(spot, scale));
    };

    for (const { line, pts } of resolvedLines) {
      if (line.role === "parcel_boundary" || pts.length === 0) continue;

      if (line.role === "building_pad") {
        let sx = 0;
        let sy = 0;
        let sz = 0;
        for (const p of pts) {
          sx += p.xMm;
          sy += p.yMm;
          sz += p.elevationMm;
        }
        emitSpot(
          { x: sx / pts.length, y: sy / pts.length },
          sz / pts.length,
          "FFE",
          line.id,
        );
        continue;
      }

      for (let i = 0; i < pts.length; i++) {
        const p = pts[i]!;
        const vKey = `${line.id}:${p.index}`;
        if (consumedSecondary.has(vKey)) continue;

        // Detect interior local high points (HP) and low points (LP) along open or closed lines.
        let inferredPrefix = defaultSpotPrefix(line.role, p.label);
        if (p.label === undefined && pts.length >= 3) {
          const prev = i > 0 ? pts[i - 1] : line.closed ? pts[pts.length - 1] : undefined;
          const next = i + 1 < pts.length ? pts[i + 1] : line.closed ? pts[0] : undefined;
          if (prev && next) {
            if (p.elevationMm > prev.elevationMm + 1 && p.elevationMm > next.elevationMm + 1) {
              inferredPrefix = "HP";
            } else if (p.elevationMm < prev.elevationMm - 1 && p.elevationMm < next.elevationMm - 1) {
              inferredPrefix = "LP";
            }
          }
        }

        let secondary: { readonly elevationMm: number; readonly prefix: string } | undefined;
        if (line.role === "curb_top") {
          const match = findNearbyVertex(curbBottomCandidates, { x: p.xMm, y: p.yMm }, 650);
          if (match) {
            consumedSecondary.add(match.key);
            secondary = { elevationMm: match.elevMm, prefix: match.prefix === "G" ? "BC" : match.prefix };
          }
        } else if (line.role === "retaining_wall_top") {
          const match = findNearbyVertex(wallBottomCandidates, { x: p.xMm, y: p.yMm }, 650);
          if (match) {
            consumedSecondary.add(match.key);
            secondary = { elevationMm: match.elevMm, prefix: match.prefix };
          }
        }

        const isEndpoint = i === 0 || i === pts.length - 1;
        const isExtremum = inferredPrefix === "HP" || inferredPrefix === "LP";
        if (p.label !== undefined || isEndpoint || isExtremum || secondary !== undefined) {
          emitSpot({ x: p.xMm, y: p.yMm }, p.elevationMm, inferredPrefix, line.id, secondary);
        }
      }
    }
  }

  if (includeSlopeArrows) {
    const emitArrow = (from: Vec2, toPt: Vec2, startElevMm: number, endElevMm: number, sourceElementId: string): void => {
      const distMm = Math.hypot(toPt.x - from.x, toPt.y - from.y);
      if (distMm < 10) return;
      const slopePct = (Math.abs(endElevMm - startElevMm) / distMm) * 100;
      const arrow: GradingSlopeAnnotation = {
        from,
        to: toPt,
        startElevMm,
        endElevMm,
        slopePct,
        sourceElementId,
      };
      slopeArrows.push(arrow);
      primitives.push(
        ...slopeArrowPrimitives({
          from,
          to: toPt,
          startElevMm,
          endElevMm,
          format: slopeFormat,
          scale,
          ...(options?.toPaper ? { toPaper: options.toPaper } : {}),
        }),
      );
      planGraphics.push(...planGraphicsForSlopeArrow(arrow, scale, slopeFormat));
    };

    // Slope arrows along drainage / paved / ADA feature line segments.
    const slopedRoles = new Set<FeatureLine["role"]>([
      "gutter",
      "curb_bottom",
      "curb_top",
      "sidewalk",
      "swale",
      "ada_route",
      "ada_ramp",
      "ada_stall",
      "daylight",
    ]);

    for (const { line, pts } of resolvedLines) {
      if (!slopedRoles.has(line.role) || pts.length < 2) continue;
      const segCount = line.closed ? pts.length : pts.length - 1;
      for (let i = 0; i < segCount; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % pts.length]!;
        const dx = b.xMm - a.xMm;
        const dy = b.yMm - a.yMm;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 500) continue;
        // Draw centered arrow covering up to 60% of the segment (capped to 4,500 mm) so symbols stay tidy.
        const arrowLen = Math.min(segLen * 0.6, 4500);
        const halfT = (arrowLen * 0.5) / segLen;
        const t0 = 0.5 - halfT;
        const t1 = 0.5 + halfT;
        const from: Vec2 = { x: a.xMm + dx * t0, y: a.yMm + dy * t0 };
        const toPt: Vec2 = { x: a.xMm + dx * t1, y: a.yMm + dy * t1 };
        const z0 = a.elevationMm + (b.elevationMm - a.elevationMm) * t0;
        const z1 = a.elevationMm + (b.elevationMm - a.elevationMm) * t1;
        emitArrow(from, toPt, z0, z1, line.id);
      }
    }

    // Grid-sampled steepest-descent slope arrows on the proposed TIN.
    if (targetSurface) {
      const targetEl = elements[targetSurface.id];
      const evaluator = targetEl ? gradingSurfaceQuery(targetEl) : null;
      if (evaluator) {
        const bounds = evaluator.boundsMm();
        const halfStep = slopeSampleSpacingMm * 0.5;
        const arrowLen = Math.min(slopeSampleSpacingMm * 0.45, 3600);
        for (let y = bounds.minY + halfStep; y < bounds.maxY; y += slopeSampleSpacingMm) {
          for (let x = bounds.minX + halfStep; x < bounds.maxX; x += slopeSampleSpacingMm) {
            const zCenter = evaluator.elevationAt(x, y);
            const slope = evaluator.slopeAt?.(x, y) ?? null;
            if (zCenter === null || !slope || slope.magnitude < 0.001) continue;
            // Steepest descent points along (-riseX, -riseY).
            const ux = -slope.riseX / slope.magnitude;
            const uy = -slope.riseY / slope.magnitude;
            const from: Vec2 = { x: x - ux * (arrowLen * 0.5), y: y - uy * (arrowLen * 0.5) };
            const toPt: Vec2 = { x: x + ux * (arrowLen * 0.5), y: y + uy * (arrowLen * 0.5) };
            const zFrom = evaluator.elevationAt(from.x, from.y);
            const zTo = evaluator.elevationAt(toPt.x, toPt.y);
            if (zFrom === null || zTo === null) continue;
            emitArrow(from, toPt, zFrom, zTo, targetSurface.id);
          }
        }
      }
    }
  }

  return { spots, slopeArrows, planGraphics, primitives };
}
