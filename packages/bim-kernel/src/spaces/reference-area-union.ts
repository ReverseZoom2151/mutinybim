import type { Vec2 } from "../types";
type ReferenceAreaRegion = { readonly points: readonly Vec2[]; readonly deductions: readonly (readonly Vec2[])[] };

/** Explicit, bounded review work, not a model-wide or draw-time geometry operation. */
export const MAX_ALIGNED_AREA_EDGES = 256;

interface Edge {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly region: number;
  readonly hole: boolean;
}

function yAt(edge: Edge, x: number): number {
  const { a, b } = edge;
  return a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y);
}

type Interval = [from: number, to: number];

function appendIntervals(ends: number[], into: Interval[]): boolean {
  if (ends.length % 2 !== 0) return false;
  ends.sort((a, b) => a - b);
  for (let i = 0; i < ends.length; i += 2) into.push([ends[i]!, ends[i + 1]!]);
  return true;
}

function unionLength(spans: Interval[]): number {
  if (spans.length === 0) return 0;
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let total = 0;
  let [start, end] = spans[0]!;
  for (let i = 1; i < spans.length; i++) {
    const [a, b] = spans[i]!;
    if (a > end) {
      total += end - start;
      start = a;
      end = b;
    } else end = Math.max(end, b);
  }
  return total + (end - start);
}

/** Area of the gross and filled unions of individually validated straight-edge regions on one plane, in mm². */
export function unionOfRegisteredAreas(regions: readonly ReferenceAreaRegion[]): { gross: number; net: number } | null {
  const origin = regions[0]?.points[0];
  if (!origin) return null;
  const edges: Edge[] = [];
  const cuts = new Set<number>();
  let pointsSeen = 0;
  for (const [region, { points, deductions }] of regions.entries()) {
    for (const [index, ring] of [points, ...deductions].entries()) {
      pointsSeen += ring.length;
      if (ring.length < 3 || pointsSeen > MAX_ALIGNED_AREA_EDGES) return null;
      const local = ring.map((point) => ({ x: point.x - origin.x, y: point.y - origin.y }));
      if (local.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y) || Math.max(Math.abs(x), Math.abs(y)) > 1e9)) return null;
      for (const [i, p] of local.entries()) {
        const q = local[(i + 1) % local.length]!;
        cuts.add(p.x);
        if (p.x === q.x) continue;
        const [a, b] = p.x < q.x ? [p, q] : [q, p];
        edges.push({ a, b, region, hole: index > 0 });
      }
    }
  }

  // Between any vertex or edge crossing, every active boundary is linear and
  // its ordering is constant. After clipping the integration at those events,
  // midpoint quadrature integrates each covered length exactly in real arithmetic.
  for (const [i, a] of edges.entries()) {
    for (let j = i + 1; j < edges.length; j++) {
      const b = edges[j]!;
      if (a.region === b.region) continue; // Each region's outer/hole rings were checked before projection.
      const lo = Math.max(a.a.x, b.a.x), hi = Math.min(a.b.x, b.b.x);
      if (lo >= hi) continue;
      const left = yAt(a, lo) - yAt(b, lo), right = yAt(a, hi) - yAt(b, hi);
      if ((left < 0 && right > 0) || (left > 0 && right < 0)) {
        const x = lo + (hi - lo) * (left / (left - right));
        if (x > lo && x < hi) cuts.add(x);
      }
    }
  }
  let gross = 0, net = 0;
  const stations = [...cuts].sort((a, b) => a - b);
  for (let i = 1; i < stations.length; i++) {
    const a = stations[i - 1]!, b = stations[i]!;
    const x = a + (b - a) * 0.5;
    if (x === a || x === b) continue; // Adjacent floating-point coordinates have no representable interior.
    const outer = regions.map(() => [] as number[]), filled = regions.map(() => [] as number[]);
    for (const edge of edges) {
      if (x <= edge.a.x || x >= edge.b.x) continue;
      const y = yAt(edge, x);
      filled[edge.region]!.push(y);
      if (!edge.hole) outer[edge.region]!.push(y);
    }
    const grossSpans: Interval[] = [], netSpans: Interval[] = [];
    for (let j = 0; j < regions.length; j++) {
      if (!appendIntervals(outer[j]!, grossSpans) || !appendIntervals(filled[j]!, netSpans)) return null;
    }
    gross += (b - a) * unionLength(grossSpans);
    net += (b - a) * unionLength(netSpans);
  }
  if (![gross, net].every(Number.isFinite) || !(net > 0) || net > gross + gross * 1e-12) return null;
  return { gross, net: Math.min(gross, net) };
}
