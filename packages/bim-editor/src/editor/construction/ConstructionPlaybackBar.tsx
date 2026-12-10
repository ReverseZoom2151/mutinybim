'use client'

import { useEffect, useMemo, useState } from 'react'
import { constructionPlaybackBasis, isPlannedDate, plannedStageDates, type ModelState } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Badge, Button, Card, Field, Input, Label } from '@permitzip/bim-ui'

const STEP_MS = 1200

export interface ConstructionPlaybackBarProps {
  readonly model: ModelState
  /** The day the live model shows (YYYY-MM-DD), or what the person is typing. */
  readonly date: string
  readonly onDate: (date: string) => void
  readonly onClose: () => void
}

/** The first planned date, to open playback on. Null when no stage has both dates. */
export function firstPlannedDate(model: ModelState): string | null {
  return plannedStageDates(model.elements)[0] ?? null
}

/**
 * 4D playback over the live model: pick a day, or step and play through the
 * planned stage start and finish dates. Work planned to start later is hidden,
 * work under way draws halftone. Planned dates only, never site progress. It
 * changes nothing in the model and drawings do not follow it.
 */
export function ConstructionPlaybackBar({ model, date, onDate, onClose }: ConstructionPlaybackBarProps) {
  const [playing, setPlaying] = useState(false)
  const [showRecorded, setShowRecorded] = useState(false)
  const dates = useMemo(() => plannedStageDates(model.elements), [model.elements])
  const valid = isPlannedDate(date)
  const basis = useMemo(() => (valid ? constructionPlaybackBasis(model, date) : null), [model, date, valid])
  const progress = basis?.planned
  const next = valid ? dates.find((d) => d > date) : dates[0]
  const previous = valid ? dates.findLast((d) => d < date) : undefined

  useEffect(() => {
    if (!playing) return
    if (!next) {
      setPlaying(false)
      return
    }
    const timer = window.setTimeout(() => onDate(next), STEP_MS)
    return () => window.clearTimeout(timer)
  }, [playing, next, onDate])

  const count = (state: 'not-started' | 'in-progress' | 'complete') => progress?.stages.filter((s) => s.state === state).length ?? 0
  const hidden = progress?.elementIds['not-started'].length ?? 0

  return (
    <Card className="absolute bottom-3 left-1/2 z-10 w-[min(44rem,calc(100%-1.5rem))] -translate-x-1/2 gap-2 p-3 shadow-sm" data-testid="construction-playback" role="region" aria-label="4D playback">
      {dates.length === 0 ? (
        <Alert>
          <AlertDescription>No construction stage has a planned start and finish yet. Add dates in Manage, then 4D Schedule &amp; Stages, and assign elements to the stages.</AlertDescription>
        </Alert>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-2">
            <Field className="gap-1">
              <Label htmlFor="construction-playback-date">Planned as of</Label>
              <Input id="construction-playback-date" type="date" className="h-8 w-40" value={date} aria-invalid={!valid}
                onChange={(event) => { setPlaying(false); onDate(event.target.value) }} />
            </Field>
            <Button size="sm" variant="outline" disabled={!previous} onClick={() => { if (previous) { setPlaying(false); onDate(previous) } }} data-testid="construction-playback-previous">
              Previous date
            </Button>
            <Button size="sm" variant="outline" disabled={!next} onClick={() => { if (next) { setPlaying(false); onDate(next) } }} data-testid="construction-playback-next">
              Next date
            </Button>
            <Button size="sm" disabled={!playing && !next} onClick={() => setPlaying(!playing)} data-testid="construction-playback-play">
              {playing ? 'Pause' : 'Play dates'}
            </Button>
            <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose} data-testid="construction-playback-close">
              Close
            </Button>
          </div>
          {valid ? (
            <p className="flex flex-wrap items-center gap-1.5 text-xs" aria-live="polite" data-testid="construction-playback-status">
              <Badge variant="outline">{count('complete')} due</Badge>
              <Badge variant="outline">{count('in-progress')} in progress (halftone)</Badge>
              <Badge variant="outline">{count('not-started')} not started</Badge>
              {progress?.stages.some((stage) => stage.workWindow === 'planned_pause') && <Badge variant="outline">Includes a planned pause</Badge>}
              {progress?.stages.some((stage) => stage.workWindow === 'unreadable_segments') && <Badge variant="outline">Some planned work windows are unreadable</Badge>}
              <span className="text-(--mutiny-muted)">{hidden === 1 ? '1 element' : `${hidden} elements`} hidden until planned to start.</span>
            </p>
          ) : (
            <p className="text-xs text-(--mutiny-danger)" role="alert">Pick a date to see what the schedule plans for it.</p>
          )}
          {basis && (
            <section className="grid gap-1.5 text-xs" aria-label="Saved stage progress">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-(--mutiny-muted)">Percentages in the displayed model, not site evidence for the selected date.</span>
                <Badge variant="outline">{basis.recorded.filter((s) => s.value.kind === 'recorded').length} with an entered percentage</Badge>
                <Button size="sm" variant="ghost" aria-expanded={showRecorded} aria-controls="construction-playback-entered"
                  onClick={() => setShowRecorded((was) => !was)}>{showRecorded ? 'Hide percentages' : 'Show percentages'}</Button>
              </div>
              <ul id="construction-playback-entered" hidden={!showRecorded} className="max-h-28 overflow-auto rounded-md border border-(--mutiny-border) p-2">
                {basis.recorded.map(({ stageId, name, value }) => <li key={stageId} className="flex justify-between gap-2 py-0.5">
                  <span>{name}</span><span>{value.kind === 'recorded' ? `${value.percent}%` : value.kind === 'invalid' ? 'Unreadable' : 'Not entered'}</span>
                </li>)}
              </ul>
            </section>
          )}
          <p className="text-xs text-(--mutiny-muted)">
            Planned dates only, not site progress. Elements in no dated stage always show{progress && progress.undatedStageIds.length > 0 ? `; ${progress.undatedStageIds.length === 1 ? '1 stage has' : `${progress.undatedStageIds.length} stages have`} no planned dates` : ''}. Drawings and the model do not change.
          </p>
        </>
      )}
      {dates.length === 0 && (
        <div className="flex justify-end">
          <Button size="sm" variant="ghost" onClick={onClose} data-testid="construction-playback-close">Close</Button>
        </div>
      )}
    </Card>
  )
}
