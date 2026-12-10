'use client'

import { useId, useRef, useState } from 'react'
import {
  lengthText, measureRunEnds, readSavedRunEndMeasurement, reopenSavedRunEndMeasurement,
  resolveRunEndAnchor, RUN_END_MEASUREMENT_MAX_BYTES, saveRunEndMeasurement, unitSystemOf,
  type RunEndAnchor, type RunEndMeasurement as Answer, type SavedRunEndMeasurement,
} from '@permitzip/bim-kernel'
import { to } from '@permitzip/bim-units'
import { Button, Field, Input, Label, NativeSelect } from '@permitzip/bim-ui'
import { selectModel, type ModelStore } from './model-store'
import { useModelSelector } from './use-model-selector'

export interface RunEndPins {
  readonly modelId: string
  readonly revision: number
  readonly first: RunEndAnchor
  readonly second?: RunEndAnchor
  readonly receipt?: SavedRunEndMeasurement
}

const WHY: Record<Extract<Answer, { kind: 'unavailable' }>['reason'], string> = {
  missing_run: 'A pinned run is no longer available.',
  not_run: 'That object is not a native run segment.',
  missing_level: 'The level of a pinned run could not be read.',
  missing_position: 'A run end does not have a readable position.',
  same_anchor: 'Choose a different run end for the second point.',
}

function anchorText(ref: RunEndAnchor): string {
  return `${ref.end === 'start' ? 'Start' : 'End'} of ${ref.elementId}`
}

export function RunEndMeasurement({ savedStore, selectedRunId, unready, pins, onPins }: {
  readonly savedStore: ModelStore
  readonly selectedRunId: string | null
  readonly unready: string | null
  readonly pins: RunEndPins | null
  readonly onPins: (pins: RunEndPins | null) => void
}) {
  const saved = useModelSelector(savedStore, selectModel)
  const endId = useId()
  const titleId = useId()
  const fileId = useId()
  const fileRead = useRef(0)
  const [fileError, setFileError] = useState<string | null>(null)
  const [end, setEnd] = useState<RunEndAnchor['end']>('start')
  const pick = selectedRunId ? { elementId: selectedRunId, end } : null
  const picked = pick && saved ? resolveRunEndAnchor(saved.elements, pick) : null
  const canPick = !unready && picked?.kind === 'point'
  const sameModel = saved !== null && pins?.modelId === saved.modelId
  const readyAtPin = !unready && sameModel && pins?.revision === saved?.revision
  const reopened = saved && sameModel && pins?.receipt ? reopenSavedRunEndMeasurement(saved, pins.receipt) : null
  const answer = saved && readyAtPin && pins?.second
    ? reopened ? (reopened.kind === 'reopened' ? reopened.measurement : null) : measureRunEnds(saved.elements, pins.first, pins.second)
    : null
  const lost = saved && sameModel && pins && [pins.first, pins.second].some((anchor) => anchor && resolveRunEndAnchor(saved.elements, anchor).kind === 'unavailable')
  const pendingWords = unready ?? (!saved ? 'Waiting for the saved model.' : null)
  const pin = (role: 'first' | 'second') => {
    // Recheck the confirmed store rather than comparing to a drag or save preview.
    const snapshot = savedStore.getSnapshot().model
    if (unready || !snapshot || !pick || resolveRunEndAnchor(snapshot.elements, pick).kind !== 'point') return
    fileRead.current++
    setFileError(null)
    if (role === 'first') onPins({ modelId: snapshot.modelId, revision: snapshot.revision, first: pick })
    else if (pins?.modelId === snapshot.modelId && pins.revision === snapshot.revision) {
      onPins({ modelId: pins.modelId, revision: pins.revision, first: pins.first, second: pick })
    }
  }
  const open = async (file?: File) => {
    if (!file) return
    const sequence = ++fileRead.current
    try {
      if (file.size > RUN_END_MEASUREMENT_MAX_BYTES) throw new Error('size')
      const receipt = readSavedRunEndMeasurement(await file.text())
      if (sequence !== fileRead.current) return
      if (!receipt) throw new Error('format')
      onPins({ modelId: receipt.modelId, revision: receipt.revision, first: receipt.first, second: receipt.second, receipt })
      setFileError(null)
    } catch {
      if (sequence === fileRead.current) setFileError('Could not open an intact saved run-end measurement.')
    }
  }
  const download = () => {
    const model = savedStore.getSnapshot().model
    if (unready || !model || !pins?.second || model.modelId !== pins.modelId || model.revision !== pins.revision) return
    if (pins.receipt && reopenSavedRunEndMeasurement(model, pins.receipt).kind !== 'reopened') return
    const text = saveRunEndMeasurement(model, pins.first, pins.second)
    if (!text) return
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'run-end-measurement.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
  const unavailable = pendingWords ?? (pins && !sameModel ? 'The model or branch changed. Pin both ends again.'
    : lost ? 'A pinned end is no longer available. Pin both ends again.'
    : pins && !readyAtPin ? 'The saved revision changed. Pin both ends again.'
    : reopened?.kind === 'unavailable' ? 'A saved anchor no longer matches its recorded run or level.'
    : answer?.kind === 'unavailable' ? WHY[answer.reason]
    : !pins && picked?.kind === 'unavailable' ? WHY[picked.reason] : null)

  if (!selectedRunId && !pins) return null
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-2 rounded-(--mutiny-radius) border border-(--mutiny-border) p-2 text-sm" data-testid="run-end-measurement">
      <h3 id={titleId} className="font-medium">Measure between run ends in 3D</h3>
      <p className="text-xs text-(--mutiny-muted)">Pin a centreline end on each run. This reads the straight distance, not surface clearance or routed length. Saved files reopen only on the exact model and revision.</p>
      {selectedRunId && (
        <Field>
          <Label htmlFor={endId}>End of the selected run</Label>
          <NativeSelect id={endId} value={end} onChange={(event) => setEnd(event.target.value === 'end' ? 'end' : 'start')}>
            <option value="start">Start</option>
            <option value="end">End</option>
          </NativeSelect>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={!canPick} onClick={() => pin('first')}>Pin first end</Button>
            <Button type="button" variant="outline" size="sm" disabled={!canPick || !readyAtPin} onClick={() => pin('second')}>Pin second end</Button>
          </div>
        </Field>
      )}
      {pins && sameModel && (
        <div className="break-all text-xs text-(--mutiny-muted)">
          <p>First: {anchorText(pins.first)}</p>
          {pins.second ? <p>Second: {anchorText(pins.second)}</p> : <p>Select the next run and pin its end.</p>}
        </div>
      )}
      {unavailable && <p role="status">Measurement unavailable. {unavailable}</p>}
      {!unavailable && answer?.kind === 'measured' && saved && (
        <dl role="status" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
          <dt>3D distance</dt><dd className="font-medium">{lengthText(to(answer.distance, 'mm'), unitSystemOf(saved))}</dd>
          <dt>In plan</dt><dd>{lengthText(to(answer.inPlan, 'mm'), unitSystemOf(saved))}</dd>
          <dt>Elevation difference</dt><dd>{lengthText(to(answer.elevationDifference, 'mm'), unitSystemOf(saved))}</dd>
          <dt>Angle into runs</dt><dd>{answer.angleIntoRuns !== null ? `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(to(answer.angleIntoRuns, 'deg'))}°` : 'Unavailable'}</dd>
          <dt>Saved revision</dt><dd>{pins?.revision}</dd>
        </dl>
      )}
      <Field>
        <Label htmlFor={fileId}>Open saved measurement</Label>
        <Input id={fileId} type="file" accept=".json,application/json" onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          void open(file)
        }} />
      </Field>
      {fileError && <p role="status">{fileError}</p>}
      <div className="flex flex-wrap gap-2">
        {!unavailable && answer?.kind === 'measured' && <Button type="button" variant="outline" size="sm" onClick={download}>Save measurement</Button>}
        {pins && <Button type="button" variant="ghost" size="sm" onClick={() => { fileRead.current++; setFileError(null); onPins(null) }}>Clear measurement</Button>}
      </div>
    </section>
  )
}
