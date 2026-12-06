import type { Vec2 } from '@permitzip/bim-kernel'
import type { LocalVectorStrokes } from './local-pdf-vector'
import type { LocalPdfPin } from './verified-local-pdf'

type Box = { readonly left: number; readonly bottom: number; readonly right: number; readonly top: number }
export type Exemplar = { readonly stroke: number; readonly point: Vec2; readonly points: LocalVectorStrokes['strokes'][number]['points'] }
type RightAngle = 0 | 90 | 180 | 270
type Match = Exemplar & { readonly rotations: readonly RightAngle[] }
export type ExemplarMatchMode = 'translations' | 'right-angle-rotations'
export type RepeatedVectorMarks = {
  readonly pin: LocalPdfPin
  readonly pageSize: Vec2
  readonly exemplar: Exemplar
  readonly matches: readonly Match[]
  readonly points: readonly Vec2[]
}
type Result = { readonly status: 'matches'; readonly marks: RepeatedVectorMarks } |
  { readonly status: 'none' | 'ambiguous'; readonly reason: string }

export function vectorExemplars(source: LocalVectorStrokes): readonly Exemplar[] {
  return source.strokes.flatMap(({ points }, index) => {
    const [a, b] = points
    const bent = points.slice(2).some((c) => (b.x - a.x) * (c.y - a.y) !== (b.y - a.y) * (c.x - a.x))
    if (!bent) return []
    const point = points.reduce((p, q) => q.x < p.x || (q.x === p.x && q.y < p.y) ? q : p)
    return [{ stroke: index + 1, point, points }]
  })
}

const boxOf = ({ points }: LocalVectorStrokes['strokes'][number]): Box => {
  const xs = points.map(({ x }) => x), ys = points.map(({ y }) => y)
  return { left: Math.min(...xs), bottom: Math.min(...ys), right: Math.max(...xs), top: Math.max(...ys) }
}

const rightAngles = [0, 90, 180, 270] as const

function rotated(points: Exemplar['points'], angle: RightAngle): Exemplar['points'] {
  if (angle === 0) return points
  const rotate = ({ x, y }: Vec2): Vec2 => {
    if (angle === 90) return { x: -y, y: x }
    if (angle === 180) return { x: -x, y: -y }
    return { x: y, y: -x }
  }
  const [a, b, ...rest] = points
  return [rotate(a), rotate(b), ...rest.map(rotate)]
}

function signatures(points: Exemplar['points'], box: Box): readonly [string, string] {
  const offsets = points.map(({ x, y }) => [x - box.left, y - box.bottom])
  return [JSON.stringify(offsets), JSON.stringify(offsets.reverse())]
}

/** Use disjoint drawing bounds, not nearest-neighbour matching or inferred grouping. */
function overlaps(a: Box, b: Box, margin: number): boolean {
  return a.left - margin <= b.right && a.right + margin >= b.left && a.bottom - margin <= b.top && a.top + margin >= b.bottom
}

/** Find exact rigid matches within the explicitly chosen angle family. Never infer scale, reflection or topology. */
export function repeatVectorExemplar(source: LocalVectorStrokes, stroke: number, mode: ExemplarMatchMode = 'translations'): Result {
  const candidates = vectorExemplars(source)
  const exemplar = candidates.find((candidate) => candidate.stroke === stroke)
  if (!exemplar) return { status: 'none', reason: 'Choose a bent stroke on the verified page to use as an exemplar.' }
  const boxes = source.strokes.map(boxOf)
  const picked = source.strokes[stroke - 1]!
  const angles = mode === 'right-angle-rotations' ? rightAngles : [0] as const
  const orientations = angles.map((angle) => {
    const points = rotated(exemplar.points, angle)
    const box = boxOf({ ...picked, points })
    const [signature] = signatures(points, box)
    return { angle, signature, width: box.right - box.left, height: box.top - box.bottom }
  })
  const matches: Match[] = []
  for (const candidate of candidates) {
    const other = source.strokes[candidate.stroke - 1]!, bounds = boxes[candidate.stroke - 1]!
    if (other.points.length !== picked.points.length) continue
    const compatible = orientations.filter(({ width, height }) => bounds.right - bounds.left === width && bounds.top - bounds.bottom === height)
    if (!compatible.length) continue
    const candidateSignatures = signatures(candidate.points, bounds)
    const rotations = compatible.filter(({ signature }) => candidateSignatures.includes(signature)).map(({ angle }) => angle)
    if (other.width !== picked.width || !rotations.length) {
      return { status: 'ambiguous', reason: 'A stroke has the same size and number of vertices but a different shape or line weight. No count was suggested.' }
    }
    matches.push({ ...candidate, rotations })
  }
  if (matches.length < 2) return { status: 'none', reason: mode === 'translations' ? 'No other identical translated stroke was found on this page.' : 'No other identical stroke was found at the checked right angles.' }
  for (const match of matches) {
    const i = match.stroke - 1
    if (boxes.some((other, j) => i !== j && overlaps(boxes[i]!, other, (picked.width + source.strokes[j]!.width) / 2))) {
      return { status: 'ambiguous', reason: 'A matched stroke touches or overlaps another stroke in the drawing bounds. No count was suggested.' }
    }
  }
  return { status: 'matches', marks: { pin: source.pin, pageSize: source.pageSize, exemplar, matches, points: matches.map(({ point }) => point) } }
}
