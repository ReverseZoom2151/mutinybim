import { outlinePath, type RedlineLinework } from './redline-review'
import type { Vec2 } from '@permitzip/bim-kernel'

const REDLINE_BEFORE = 'color-mix(in srgb, var(--mutiny-viewer-hover) 60%, var(--mutiny-accent-foreground))'
const REDLINE_AFTER = 'color-mix(in srgb, var(--mutiny-selection) 72%, var(--mutiny-accent-foreground))'

/** A non-interactive sheet-only layer. The previous projection is never model selection geometry. */
export function RedlineGeometry({ lines, paper }: { readonly lines: RedlineLinework; readonly paper: Vec2 }) {
  if (lines.before.length === 0 && lines.after.length === 0) return null
  return (
    <svg width={paper.x} height={paper.y} overflow="hidden" pointerEvents="none" aria-hidden="true" data-testid="redline-geometry">
      {lines.before.length > 0 && <path d={lines.before.map(outlinePath).join(' ')} fill="none" stroke={REDLINE_BEFORE} strokeOpacity={0.75} strokeWidth={0.38} strokeDasharray="1.7 1.1" data-testid="redline-geometry-before" />}
      {lines.after.length > 0 && <path d={lines.after.map(outlinePath).join(' ')} fill="none" stroke={REDLINE_AFTER} strokeWidth={0.62} data-testid="redline-geometry-after" />}
    </svg>
  )
}
