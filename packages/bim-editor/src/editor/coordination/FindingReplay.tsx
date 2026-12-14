import { useEffect, useState } from 'react'
import { z } from 'zod'
import type { ModelState } from '@permitzip/bim-kernel'
import { PACK_READ_POINT, WHOLE_MODEL_READ_SCOPE, isPackRefusal, modelStatePackSet, withPackSet } from '@permitzip/bim-kernel/packs'
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from '@permitzip/bim-lint'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../ui/dialog'

const replaySchema = z.object({
  mark: z.string(), property: z.string(), setId: z.string(), opening: z.string(),
  width: z.number().positive(), height: z.number().positive(), right: z.boolean(), outward: z.boolean(),
  frames: z.array(z.object({
    index: z.number().int().nonnegative(), label: z.string(), open: z.boolean(),
    state: z.record(z.string(), z.union([z.boolean(), z.string(), z.number()])),
  })).min(1),
})
type Replay = z.infer<typeof replaySchema>

// Orthographic projection in the door's local coordinates. Only the two
// discrete leaf positions represented by the checker are drawn.
function Leaf({ replay, open }: { replay: Replay; open: boolean }) {
  const scale = 150 / Math.max(replay.height, replay.width)
  const w = replay.width * scale
  const h = replay.height * scale
  const hinge = replay.right ? w / 2 : -w / 2
  const tip = open ? hinge : -hinge
  const depth = open ? (replay.outward ? -w : w) : 0
  const project = (x: number, y: number, z: number) => [170 + 0.82 * x - 0.55 * y, 144 + 0.18 * x + 0.32 * y + h / 2 - z].join(',')
  const panel = (x: number, y: number) => [project(hinge, 0, 0), project(hinge, 0, h), project(x, y, h), project(x, y, 0)].join(' ')
  return (
    <svg viewBox="0 0 340 288" role="img" aria-label={replay.mark + (open ? ' open' : ' closed')} className="h-52 w-full">
      <polygon points={panel(-hinge, 0)} stroke="currentColor" strokeWidth="5" strokeLinejoin="round" fill="none" opacity=".45" />
      <polygon points={panel(tip, depth)} stroke="currentColor" strokeWidth="2" fill="currentColor" fillOpacity=".15" />
      <polyline points={[project(hinge, 0, 0), project(hinge, 0, h)].join(' ')} stroke="currentColor" strokeWidth="4" />
      <polyline points={[0.78, 0.92].map(t => project(hinge + (tip - hinge) * t, depth * t, h * 0.47)).join(' ')} stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
    </svg>
  )
}

export function TracePlayer({ replay }: { replay: Replay }) {
  const [step, move] = useState(0)
  const [playing, play] = useState(false)
  const last = replay.frames.length - 1
  const frame = replay.frames[step]!
  useEffect(() => {
    if (!playing) return
    if (step === last) { play(false); return }
    const timer = setTimeout(() => move(step + 1), 650)
    return () => clearTimeout(timer)
  }, [playing, step, last])
  return (
    <>
      <DialogDescription>{replay.opening} · {replay.property} · Set {replay.setId}</DialogDescription>
      <div className="grid grid-cols-2 items-center gap-2">
        <Leaf replay={replay} open={frame.open} />
        <dl className="grid gap-1 text-xs">
          {Object.entries(frame.state).map(([name, value]) => (
            <div className="flex flex-wrap items-center justify-between gap-1" key={name}>
              <dt>{name}</dt>
              <dd><Badge variant={value === true ? 'default' : 'outline'}>{typeof value === 'boolean' ? (value ? 'On' : 'Off') : value}</Badge></dd>
            </div>
          ))}
        </dl>
      </div>
      <p className="text-sm" aria-live="polite">Step {step} of {last} · {frame.label}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={!step} onClick={() => { play(false); move(step - 1) }}>Back</Button>
        <Button size="sm" disabled={!last} onClick={() => { if (step === last) move(0); play(!playing) }}>{playing ? 'Pause' : step === last ? 'Restart' : 'Play'}</Button>
        <Button size="sm" variant="outline" disabled={step === last} onClick={() => { play(false); move(step + 1) }}>Next</Button>
      </div>
      <p className="text-xs text-muted-foreground">Read-only schematic · Timer counts are half-second ticks. Playback speed is illustrative.</p>
    </>
  )
}

/** An opt-in pack can provide a finding_replay read. Nothing runs until clicked. */
export function FindingReplay({ model, finding }: { model: ModelState; finding: Finding }) {
  const [result, show] = useState<Replay | string | null>(null)
  const packs = modelStatePackSet(model)
  const read = packs?.items(PACK_READ_POINT).find(r => r.id === finding.rule.split('.')[0] + '.finding_replay')
  if (!packs || !read || finding.elementIds.length !== 1) return null
  const start = () => {
    try {
      const answer = withPackSet(packs, () => read.run(model, { elementId: finding.elementIds[0], rule: finding.rule, subject: finding.subject }, WHOLE_MODEL_READ_SCOPE))
      show(isPackRefusal(answer) ? answer.refused : replaySchema.parse(answer))
    } catch {
      show('The trace could not be verified. Refresh the checks.')
    }
  }
  return (
    <Dialog open={result !== null} onOpenChange={open => { if (!open) show(null) }}>
      <Button size="sm" variant="outline" onClick={start}>Replay</Button>
      <DialogContent onEscapeKeyDown={e => e.stopPropagation()} className="max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle>{result && typeof result !== 'string' ? result.mark + ' · Replay' : 'Replay unavailable'}</DialogTitle></DialogHeader>
        {typeof result === 'string' ? <DialogDescription>{result}</DialogDescription> : result && <TracePlayer replay={result} />}
      </DialogContent>
    </Dialog>
  )
}

/** A local host has no server acceptances, settings or linked models. Only run
 * when asked and only show findings whose add-on can provide a replay. */
export function LocalReplays({ model }: { model: ModelState }) {
  const [results, setResults] = useState<readonly Finding[] | string | null>(null)
  const packs = modelStatePackSet(model)
  const readers = packs?.items(PACK_READ_POINT).filter(r => r.id.endsWith('.finding_replay'))
  if (!packs || !readers?.length) return null
  const run = () => {
    try {
      const found = withPackSet(packs, () => {
        const engine = new LintEngine()
        engine.build(model)
        return engine.check({ config: DEFAULT_LINT_CONFIG })
      })
      setResults(found.filter(f => f.subject && f.elementIds.length === 1 && readers.some(r => r.id === f.rule.split('.')[0] + '.finding_replay')))
    } catch {
      setResults('The local check failed. No traces are available.')
    }
  }
  return (
    <section className="grid gap-2 text-sm" data-testid="local-replays">
      <Button variant="outline" size="sm" onClick={run}>Check local replays</Button>
      <p className="text-xs text-muted-foreground">Uses default checks for this model only. Excludes linked models and saved acceptances.</p>
      {typeof results === 'string' ? <p>{results}</p> : results && (results.length ? results.map(finding => (
        <div key={finding.id} className="grid gap-1 border-t pt-2" data-testid="local-replay">
          <p>{finding.message}</p>
          <FindingReplay model={model} finding={finding} />
        </div>
      )) : <p>No replayable findings in the local check.</p>)}
    </section>
  )
}
