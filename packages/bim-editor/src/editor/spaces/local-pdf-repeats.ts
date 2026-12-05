import type { Vec2 } from '@permitzip/bim-kernel'
import type { LocalVectorStrokes } from './local-pdf-vector'
import type { LocalPdfPin } from './verified-local-pdf'

type Box = { readonly left: number; readonly bottom: number; readonly right: number; readonly top: number }
export type Exemplar = { readonly stroke: number; readonly point: Vec2; readonly points: LocalVectorStrokes['strokes'][number]['points'] }
export type RepeatedVectorMarks = {
  readonly pin: LocalPdfPin
  readonly pageSize: Vec2
  readonly exemplar: Exemplar
  readonly matches: readonly Exemplar[]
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

function signatures(mark: Exemplar, box: Box): readonly [string, string] {
  const offsets = mark.points.map(({ x, y }) => [x - box.left, y - box.bottom])
  return [JSON.stringify(offsets), JSON.stringify(offsets.reverse())]
}

/** Use disjoint drawing bounds, not nearest-neighbour matching or inferred grouping. */
function overlaps(a: Box, b: Box, margin: number): boolean {
  return a.left - margin <= b.right && a.right + margin >= b.left && a.bottom - margin <= b.top && a.top + margin >= b.bottom
}

/** Find exact translations of one explicitly selected bent path. Different line weights or topology are not matches. */
export function repeatVectorExemplar(source: LocalVectorStrokes, stroke: number): Result {
  const candidates = vectorExemplars(source)
  const exemplar = candidates.find((candidate) => candidate.stroke === stroke)
  if (!exemplar) return { status: 'none', reason: 'Choose a bent stroke on the verified page to use as an exemplar.' }
  const boxes = source.strokes.map(boxOf)
  const picked = source.strokes[stroke - 1]!, box = boxes[stroke - 1]!
  const [signature] = signatures(exemplar, box)
  const matches: Exemplar[] = []
  for (const candidate of candidates) {
    const other = source.strokes[candidate.stroke - 1]!, bounds = boxes[candidate.stroke - 1]!
    if (other.points.length !== picked.points.length || bounds.right - bounds.left !== box.right - box.left || bounds.top - bounds.bottom !== box.top - box.bottom) continue
    if (other.width !== picked.width || !signatures(candidate, bounds).includes(signature)) {
      return { status: 'ambiguous', reason: 'A stroke has the same size and number of vertices but a different shape or line weight. No count was suggested.' }
    }
    matches.push(candidate)
  }
  if (matches.length < 2) return { status: 'none', reason: 'No other identical translated stroke was found on this page.' }
  for (const match of matches) {
    const i = match.stroke - 1
    if (boxes.some((other, j) => i !== j && overlaps(boxes[i]!, other, (picked.width + source.strokes[j]!.width) / 2))) {
      return { status: 'ambiguous', reason: 'A matched stroke touches or overlaps another stroke in the drawing bounds. No count was suggested.' }
    }
  }
  return { status: 'matches', marks: { pin: source.pin, pageSize: source.pageSize, exemplar, matches, points: matches.map(({ point }) => point) } }
}
