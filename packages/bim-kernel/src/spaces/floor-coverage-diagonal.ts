import type { Vec2 } from "../types";
import type { Box } from "./space-geometry";

const MAX_BAND_WORK = 262_144;
const MAX_BANDS = 2048;
// Bound exact products and keep the final rational-to-length conversion finite.
const MAX_GRID_COORD = 1n << 100n;

export interface CoverageRing { readonly points: readonly Vec2[]; readonly roomId?: string }
interface GridPoint { readonly x: bigint; readonly y: bigint }
interface Fraction { readonly n: bigint; readonly d: bigint }
interface SpanEdge {
  readonly a: GridPoint;
  readonly b: GridPoint;
  readonly dx: bigint;
  readonly dy: bigint;
  readonly roomId?: string;
}

const cmp = (a: Fraction, b: Fraction): number => {
  const difference = a.n * b.d - b.n * a.d;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
};
const difference = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.d - b.n * a.d, d: a.d * b.d });
const midpoint = (a: Fraction, b: Fraction): Fraction => ({ n: a.n * b.d + b.n * a.d, d: 2n * a.d * b.d });
const integer = (n: bigint): Fraction => ({ n, d: 1n });

function reduced(x: Fraction): Fraction {
  let a = x.n < 0n ? -x.n : x.n;
  let b = x.d;
  while (b !== 0n) [a, b] = [b, a % b];
  return { n: x.n / a, d: x.d / a };
}

// Lift the stored binary coordinates without snapping. Exact predicates keep
// crossing order and coincident edges stable even in nearly parallel plans.
function exactGrid(rings: readonly CoverageRing[]) {
  const bits = new DataView(new ArrayBuffer(8));
  let scale: number | undefined;
  const dyadic = (value: number) => {
    bits.setFloat64(0, value);
    const raw = bits.getBigUint64(0);
    const encoded = Number((raw >> 52n) & 0x7ffn);
    let n = (raw & ((1n << 52n) - 1n)) | (encoded === 0 ? 0n : 1n << 52n);
    let exponent = encoded === 0 ? -1074 : encoded - 1075;
    if (n !== 0n) {
      while ((n & 1n) === 0n) { n >>= 1n; exponent++; }
      scale = scale === undefined ? exponent : Math.min(scale, exponent);
    }
    return { n: raw >> 63n ? -n : n, exponent };
  };
  const points = rings.map(({ points }) => points.map(({ x, y }) => ({ x: dyadic(x), y: dyadic(y) })));
  const unitExponent = scale ?? 0;
  const lift = ({ n, exponent }: ReturnType<typeof dyadic>) => n === 0n ? 0n : n << BigInt(exponent - unitExponent);
  const x = lift(points[0]![0]!.x), y = lift(points[0]![0]!.y);
  const local = points.map((ring) => ring.map((p) => ({ x: lift(p.x) - x, y: lift(p.y) - y })));
  if (local.some((ring) => ring.some((p) => p.x <= -MAX_GRID_COORD || p.x >= MAX_GRID_COORD || p.y <= -MAX_GRID_COORD || p.y >= MAX_GRID_COORD))) return;
  return {
    local, toLength: ({ n, d }: Fraction) => (Number(n) / Number(d)) * 2 ** unitExponent,
    xMin: local[0]!.reduce((best, p) => p.x < best ? p.x : best, 0n),
    xMax: local[0]!.reduce((best, p) => p.x > best ? p.x : best, 0n),
    origin: rings[0]!.points[0]!,
  };
}

function yAt(edge: SpanEdge, x: Fraction): Fraction {
  const d = edge.dx * x.d;
  return { n: edge.a.y * d + edge.dy * (x.n - edge.a.x * x.d), d };
}

function crossing(a: SpanEdge, b: SpanEdge): Fraction | undefined {
  if (a.b.x <= b.a.x || b.b.x <= a.a.x) return;
  let d = a.dx * b.dy - a.dy * b.dx;
  if (d === 0n) return;
  const x = b.a.x - a.a.x, y = b.a.y - a.a.y;
  let at = x * b.dy - y * b.dx, bt = x * a.dy - y * a.dx;
  if (d < 0n) { d = -d; at = -at; bt = -bt; }
  // An endpoint already cuts the sweep at its own x. Collinear segments
  // are grouped at identical y rather than treated as intersections.
  if (at <= 0n || at >= d || bt <= 0n || bt >= d) return;
  return reduced({ n: a.a.x * d + a.dx * at, d });
}

type Cell = (mm2: number, roomIds: ReadonlySet<string>, region: () => { box: Box; outline: readonly Vec2[] }) => void;

/** Visits positive disjoint slab cells from validated rings (the slab outer ring first). A refusal invalidates prior cells. */
export function visitDiagonalCoverage(rings: readonly CoverageRing[], cell: Cell): "complex" | "unreadable" | undefined {
  const grid = exactGrid(rings);
  if (!grid) return "unreadable";
  const { local, toLength, xMin, xMax, origin } = grid;
  const edges: SpanEdge[] = [], cuts = new Map<string, Fraction>();
  const addCut = (x: Fraction) => {
    if (xMin * x.d <= x.n && x.n <= xMax * x.d) cuts.set(x.n.toString() + "/" + x.d.toString(), x);
  };
  for (const [index, ring] of local.entries()) {
    for (const [i, p] of ring.entries()) {
      addCut(integer(p.x));
      const q = ring[(i + 1) % ring.length]!;
      if (p.x === q.x) continue;
      const [a, b] = p.x < q.x ? [p, q] : [q, p];
      edges.push({ a, b, dx: b.x - a.x, dy: b.y - a.y, roomId: rings[index]!.roomId });
    }
  }
  const tooComplex = () => cuts.size > 1 + MAX_BANDS || (cuts.size - 1) * edges.length > MAX_BAND_WORK;
  if (tooComplex()) return "complex";
  for (const [i, a] of edges.entries()) {
    for (let j = i + 1; j < edges.length; j++) {
      const x = crossing(a, edges[j]!);
      if (x) { addCut(x); if (tooComplex()) return "complex"; }
    }
  }

  const xs = [...cuts.values()].sort(cmp);
  for (let i = 1; i < xs.length; i++) {
    const x0 = xs[i - 1]!, x1 = xs[i]!, mid = midpoint(x0, x1);
    // Between two consecutive vertex/crossing events lines cannot change order.
    // The midpoint only sorts edges. The area uses both exact endpoints.
    const entries = edges.filter(({ a, b }) => a.x * x0.d <= x0.n && x1.n <= b.x * x1.d)
      .map((edge) => ({ edge, y: yAt(edge, mid) })).sort((a, b) => cmp(a.y, b.y));
    const active = new Set<string>();
    const width = toLength(difference(x1, x0));
    let solid = false, at = 0;
    while (at < entries.length) {
      const lower = entries[at]!;
      while (entries[at] && cmp(entries[at]!.y, lower.y) === 0) {
        const { roomId } = entries[at++]!.edge;
        if (roomId === undefined) solid = !solid;
        else if (!active.delete(roomId)) active.add(roomId);
      }
      const upper = entries[at];
      if (!solid || !upper) continue;
      const low0 = yAt(lower.edge, x0), low1 = yAt(lower.edge, x1);
      const high0 = yAt(upper.edge, x0), high1 = yAt(upper.edge, x1);
      const gap0 = difference(high0, low0), gap1 = difference(high1, low1);
      if (gap0.n < 0n || gap1.n < 0n) return "unreadable";
      const mm2 = width * (toLength(gap0) + toLength(gap1)) / 2;
      if (!(mm2 > 0) || !Number.isFinite(mm2)) return "unreadable";
      cell(mm2, active, () => {
        const xLeft = origin.x + toLength(x0), xRight = origin.x + toLength(x1);
        const yLowLeft = origin.y + toLength(low0), yLowRight = origin.y + toLength(low1);
        const yHighLeft = origin.y + toLength(high0), yHighRight = origin.y + toLength(high1);
        return {
          box: { minX: xLeft, maxX: xRight, minY: Math.min(yLowLeft, yLowRight), maxY: Math.max(yHighLeft, yHighRight) },
          outline: [
            { x: xLeft, y: yLowLeft }, { x: xRight, y: yLowRight },
            ...(gap1.n === 0n ? [] : [{ x: xRight, y: yHighRight }]),
            ...(gap0.n === 0n ? [] : [{ x: xLeft, y: yHighLeft }]),
          ],
        };
      });
    }
    if (solid || active.size > 0) return "unreadable";
  }
  return undefined;
}