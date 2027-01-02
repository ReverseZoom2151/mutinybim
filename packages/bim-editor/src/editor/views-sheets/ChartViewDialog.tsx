// SPDX-License-Identifier: Apache-2.0
'use client'

import { useMemo, useState } from 'react'
import {
  CHART_AGGREGATES,
  CHART_MARKS,
  CHART_LIMITS,
  CHART_NAMED,
  CHART_SCALES,
  CHART_SIZE_MM,
  chartSource,
  chartSources,
  chartSpace,
  chartSpaces,
  evaluateChart,
  type ChartAggregate,
  type ChartNamed,
  type ChartScale,
  type ModelState,
  type Sheet,
  type UnitSystem,
  type ViewElement,
} from '@permitzip/bim-kernel'
import Plus from 'lucide-react/icons/plus'
import Trash2 from 'lucide-react/icons/trash-2'
import { Alert, AlertDescription } from '../../ui/alert'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog'
import { Field, FieldDescription, FieldLabel } from '../../ui/field'
import { Input } from '../../ui/input'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '../../ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '../../ui/toggle-group'
import { ChartLivePreview } from './ChartLivePreview'
import {
  buildChartDefinition,
  choicesForSource,
  cellText,
  defaultChartDraft,
  draftFromChartView,
  inspectChartSource,
  planChartCommand,
  starterTypedTable,
  suggestLayerFields,
  tableDraftToParams,
  type ChartAxisDraft,
  type ChartEditorDraft,
  type ChartLayerDraft,
  type TypedTableDraft,
} from './chart-editor-model'
import type { SubmitCommand } from './types'

const NONE_VALUE = '__none__'
const AUTO_VALUE = '__auto__'
// Column ids are supplied by schedules, scripts and add-ons. Even "__none__" is a legal id.
const columnValue = (id: string | undefined) => id ? `col:${id}` : NONE_VALUE


const MARK_LABELS: Readonly<Record<string, string>> = {
  bar: 'Bar',
  line: 'Line',
  step: 'Step line',
  area: 'Area',
  band: 'Band (range)',
  scatter: 'Scatter points',
}

const AGGREGATE_LABELS: Readonly<Record<ChartAggregate, string>> = {
  sum: 'Sum',
  mean: 'Average (mean)',
  min: 'Minimum',
  max: 'Maximum',
  count: 'Count',
}

const SCALE_LABELS: Readonly<Record<ChartScale, string>> = {
  linear: 'Linear',
  log: 'Logarithmic',
  category: 'Category',
  time: 'Time',
}

const NAMED_LABELS: Readonly<Record<ChartNamed, string>> = {
  legend: 'In legend',
  end: 'At line end',
  none: 'Hidden',
}

export interface ChartViewDialogProps {
  readonly model: ModelState
  readonly units: UnitSystem
  readonly mode: 'create' | 'edit'
  readonly view?: ViewElement | null
  readonly activeSheet?: Sheet | null
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly submit: SubmitCommand
  readonly onClose: () => void
  readonly onSaved: (viewId: string, sheetId: string | null) => void
}

function nextColumnId(table: TypedTableDraft): string {
  const used = new Set(table.columns.map((col) => col.id))
  let n = used.size + 1
  while (used.has(`col_${n}`)) n++
  return `col_${n}`
}

function nextLayerId(layers: readonly ChartLayerDraft[]): string {
  const used = new Set(layers.map((l) => l.id))
  for (let i = layers.length + 1; i <= 99; i++) {
    const id = `layer-${i}`
    if (!used.has(id)) return id
  }
  return `layer-${Date.now().toString(36)}`
}

/**
 * Create and edit live chart views in the editor (#2505 PR 3) with a live WYSIWYG
 * preview drawn by `@permitzip/bim-kernel`'s `evaluateChart` + `drawChart`.
 */
export function ChartViewDialog({
  model,
  units,
  mode,
  view,
  activeSheet,
  canEdit,
  blockedReason,
  submit,
  onClose,
  onSaved,
}: ChartViewDialogProps) {
  const [draft, setDraft] = useState<ChartEditorDraft>(() =>
    mode === 'edit' && view ? draftFromChartView(view) : defaultChartDraft(model),
  )
  const [placeOnSheet, setPlaceOnSheet] = useState<boolean>(mode === 'create' && Boolean(activeSheet))
  const [monochrome, setMonochrome] = useState<boolean>(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const registeredSources = useMemo(() => chartSources(), [])
  const registeredSpaces = useMemo(() => chartSpaces(), [])

  const activeSourceChoices = useMemo(() => choicesForSource(model, draft.sourceType), [model, draft.sourceType])
  const selectedChoiceIdx = useMemo(() => {
    const target = JSON.stringify(draft.sourceParams)
    return activeSourceChoices.findIndex((c) => JSON.stringify(c.params) === target)
  }, [activeSourceChoices, draft.sourceParams])

  const effectiveSourceParams = useMemo(
    () => (draft.sourceType === 'table' ? tableDraftToParams(draft.table) : draft.sourceParams),
    [draft.sourceType, draft.table, draft.sourceParams],
  )

  const sourceInspection = useMemo(
    () => inspectChartSource(model, draft.sourceType, effectiveSourceParams),
    [model, draft.sourceType, effectiveSourceParams],
  )
  const columns = sourceInspection.ok ? sourceInspection.columns : []

  const activeSpace = useMemo(() => chartSpace(draft.space), [draft.space])
  const extraInspections = useMemo(() => new Map(draft.extraSources.map((source) => {
    const read = inspectChartSource(model, source.source, source.params ?? {})
    return [source.id, read] as const
  })), [model, draft.extraSources])
  const inspectionFor = (source: string) => source === draft.primarySourceId ? sourceInspection : extraInspections.get(source)
  const columnsFor = (source: string) => {
    const inspection = inspectionFor(source)
    return inspection?.ok ? inspection.columns : []
  }
  const hasElementRows = (source: string) => {
    const inspection = inspectionFor(source)
    return inspection?.ok && inspection.hasElementRows
  }

  const built = useMemo(() => buildChartDefinition(draft), [draft])
  const previewEval = useMemo(
    () => (built.ok ? evaluateChart(model, built.definition) : null),
    [model, built],
  )
  const previewRefused = !built.ok ? built.error : previewEval && 'refused' in previewEval ? previewEval.refused : null

  const updateSource = (nextSourceType: string) => {
    if (draft.sourceType === nextSourceType) return
    const nextChoices = choicesForSource(model, nextSourceType)
    const nextTable: TypedTableDraft = nextSourceType === 'table' ? (draft.table.columns.length > 0 ? draft.table : starterTypedTable()) : draft.table
    const nextParams: Readonly<Record<string, unknown>> =
      nextSourceType === 'table' ? tableDraftToParams(nextTable) : (nextChoices[0]?.params ?? {})
    const inspected = inspectChartSource(model, nextSourceType, nextParams)
    const cols = inspected.ok ? inspected.columns : []
    const suggested = suggestLayerFields(draft.space, cols, inspected.ok && inspected.hasElementRows)
    setDraft((prev) => ({
      ...prev,
      sourceType: nextSourceType,
      sourceParams: nextParams,
      table: nextTable,
      layers: prev.layers.map((layer) =>
        layer.source === prev.primarySourceId && !Object.values(layer.fields).every((field) => cols.some((c) => c.id === field))
          ? { ...layer, ...suggested, positionIndex: undefined, stacked: false }
          : layer,
      ),
    }))
    setSaveError(null)
  }

  const updateSourceChoice = (choiceIdxRaw: string) => {
    const idx = Number(choiceIdxRaw)
    const choice = Number.isInteger(idx) ? activeSourceChoices[idx] : undefined
    if (!choice) return
    const inspected = inspectChartSource(model, draft.sourceType, choice.params)
    const cols = inspected.ok ? inspected.columns : []
    const colIds = new Set(cols.map((c) => c.id))
    const previous = suggestLayerFields(draft.space, columns, hasElementRows(draft.primarySourceId))
    const suggested = suggestLayerFields(draft.space, cols, inspected.ok && inspected.hasElementRows)
    setDraft((prev) => ({
      ...prev,
      sourceParams: choice.params,
      layers: prev.layers.map((layer) => {
        if (layer.source !== prev.primarySourceId) return layer
        const stillValid = Object.values(layer.fields).every((colId) => colIds.has(colId))
        const followsSuggestion = layer.mark === previous.mark && layer.aggregate === previous.aggregate &&
          Object.keys(layer.fields).length === Object.keys(previous.fields).length &&
          Object.entries(previous.fields).every(([key, value]) => layer.fields[key] === value)
        if (stillValid && followsSuggestion && previous.mark !== suggested.mark) return { ...layer, mark: suggested.mark }
        return stillValid ? layer : { ...layer, ...suggested, positionIndex: undefined, stacked: false }
      }),
    }))
    setSaveError(null)
  }

  const updateSpace = (nextSpaceId: string) => {
    if (draft.space === nextSpaceId) return
    setDraft((prev) => ({
      ...prev,
      space: nextSpaceId,
      spaceOptions: undefined,
      layers: prev.layers.map((layer) => ({
        ...layer,
        ...suggestLayerFields(nextSpaceId, columnsFor(layer.source), hasElementRows(layer.source)),
        positionIndex: undefined,
        stacked: false,
      })),
    }))
    setSaveError(null)
  }

  const updateLayer = (idx: number, patch: Partial<ChartLayerDraft>) => {
    setDraft((prev) => ({
      ...prev,
      layers: prev.layers.map((l, i) => (i === idx ? { ...l, ...patch } : l)),
    }))
    setSaveError(null)
  }

  const updateLayerField = (idx: number, channel: string, columnId: string) => {
    setDraft((prev) => ({
      ...prev,
      layers: prev.layers.map((l, i) => {
        if (i !== idx) return l
        const nextFields = { ...l.fields }
        if (columnId === NONE_VALUE || !columnId) delete nextFields[channel]
        else nextFields[channel] = columnId.slice('col:'.length)
        return { ...l, fields: nextFields }
      }),
    }))
    setSaveError(null)
  }

  const addLayer = () => {
    const suggested = suggestLayerFields(draft.space, columns, hasElementRows(draft.primarySourceId))
    setDraft((prev) => ({
      ...prev,
      layers: [
        ...prev.layers,
        {
          id: nextLayerId(prev.layers),
          source: prev.primarySourceId,
          mark: suggested.mark,
          fields: suggested.fields,
          aggregate: suggested.aggregate,
          stacked: false,
          values: 'auto',
          order: '',
          label: '',
          named: '',
        },
      ],
    }))
  }

  const removeLayer = (idx: number) => {
    setDraft((prev) => {
      if (prev.layers.length <= 1) return prev
      return { ...prev, layers: prev.layers.filter((_, i) => i !== idx) }
    })
  }

  const updateAxis = (which: 'x' | 'y', patch: Partial<ChartAxisDraft>) => {
    setDraft((prev) => ({ ...prev, [which]: { ...prev[which], ...patch } }))
    setSaveError(null)
  }

  const updateTable = (updater: (t: TypedTableDraft) => TypedTableDraft) => {
    setDraft((prev) => {
      const nextTable = updater(prev.table)
      return {
        ...prev,
        table: nextTable,
        sourceParams: tableDraftToParams(nextTable),
      }
    })
    setSaveError(null)
  }

  const handleSave = () => {
    if (!canEdit) {
      setSaveError(blockedReason)
      return
    }
    if (!built.ok) {
      setSaveError(built.error)
      return
    }
    if (previewEval && 'refused' in previewEval) {
      setSaveError(previewEval.refused)
      return
    }
    const planned =
      mode === 'edit' && view
        ? planChartCommand(model, { mode: 'edit', view, name: draft.name, definition: built.definition })
        : planChartCommand(model, {
            mode: 'create',
            name: draft.name,
            definition: built.definition,
            sheet: placeOnSheet ? activeSheet ?? null : null,
          })
    if (!planned.ok) {
      setSaveError(planned.reason)
      return
    }
    const refusal = submit(planned.command, planned.label)
    if (refusal) {
      setSaveError(refusal)
      return
    }
    onSaved(planned.viewId, planned.sheetId)
  }

  const groupedChoices = useMemo(() => {
    const groups = new Map<string, Array<{ readonly idx: number; readonly choice: (typeof activeSourceChoices)[number] }>>()
    activeSourceChoices.forEach((choice, idx) => {
      const key = choice.group ?? ''
      const list = groups.get(key)
      if (list) list.push({ idx, choice })
      else groups.set(key, [{ idx, choice }])
    })
    return [...groups.entries()]
  }, [activeSourceChoices])

  const canSave = canEdit && draft.name.trim().length > 0 && built.ok && !(previewEval && 'refused' in previewEval)

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[90vh] max-w-5xl flex-col gap-3 overflow-hidden p-5 sm:max-w-5xl" data-testid="chart-view-dialog">
        <DialogHeader className="shrink-0">
          <DialogTitle>{mode === 'edit' ? 'Edit chart' : 'New chart'}</DialogTitle>
          <DialogDescription>
            Choose a live data source, map columns to marks, and preview the exact drawing that prints on sheets and PDFs.
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 overflow-y-auto pr-1 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
          {/* Left column: Chart definition controls */}
          <div className="flex min-w-0 flex-col gap-3">
            <Field>
              <FieldLabel htmlFor="chart-view-name">Chart name</FieldLabel>
              <Input
                id="chart-view-name"
                value={draft.name}
                onChange={(e) => {
                  setDraft((p) => ({ ...p, name: e.target.value }))
                  setSaveError(null)
                }}
                placeholder="Room area by level"
                data-testid="chart-name-input"
              />
            </Field>

            <Tabs defaultValue="data" className="w-full">
              <TabsList className="grid w-full grid-cols-3">
                <TabsTrigger value="data" data-testid="chart-tab-data">Data</TabsTrigger>
                <TabsTrigger value="layers" data-testid="chart-tab-layers">Layers ({draft.layers.length})</TabsTrigger>
                <TabsTrigger value="axes" data-testid="chart-tab-axes">Axes &amp; Size</TabsTrigger>
              </TabsList>

              {/* DATA TAB */}
              <TabsContent value="data" className="mt-3 flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="chart-space-select">Chart space</FieldLabel>
                    <Select value={draft.space} onValueChange={updateSpace}>
                      <SelectTrigger id="chart-space-select" data-testid="chart-space-select">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {registeredSpaces.map((sp) => (
                          <SelectItem key={sp.id} value={sp.id}>
                            {sp.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="chart-source-select">Data source</FieldLabel>
                    <Select value={draft.sourceType} onValueChange={updateSource}>
                      <SelectTrigger id="chart-source-select" data-testid="chart-source-select">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {registeredSources.map((src) => (
                          <SelectItem key={src.id} value={src.id}>
                            {src.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>

                {draft.sourceType === 'table' ? (
                  <div className="flex flex-col gap-2 rounded-md border border-border p-2.5" data-testid="chart-typed-table">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium">Typed table values</span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            updateTable((t) => ({
                              columns: [...t.columns, { id: nextColumnId(t), label: `Column ${t.columns.length + 1}`, unit: '' }],
                              rows: t.rows.map((r) => [...r, ...Array<null>(Math.max(0, t.columns.length - r.length + 1)).fill(null)]),
                            }))
                          }
                        >
                          <Plus className="size-3.5" aria-hidden />
                          Column
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            updateTable((t) => ({
                              ...t,
                              rows: [...t.rows, t.columns.map(() => null)],
                            }))
                          }
                          data-testid="chart-table-add-row"
                        >
                          <Plus className="size-3.5" aria-hidden />
                          Row
                        </Button>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-border">
                            {draft.table.columns.map((col, colIdx) => (
                              <th key={col.id} className="p-1 text-left font-normal">
                                <div className="flex flex-col gap-1">
                                  <Input
                                    value={col.label}
                                    aria-label={`Column ${colIdx + 1} label`}
                                    placeholder="Label"
                                    className="h-7 text-xs"
                                    onChange={(e) =>
                                      updateTable((t) => ({
                                        ...t,
                                        columns: t.columns.map((c, i) => (i === colIdx ? { ...c, label: e.target.value } : c)),
                                      }))
                                    }
                                  />
                                  <Input
                                    value={col.unit}
                                    aria-label={`Column ${colIdx + 1} unit`}
                                    placeholder="Unit (opt)"
                                    className="h-6 text-[11px]"
                                    onChange={(e) =>
                                      updateTable((t) => ({
                                        ...t,
                                        columns: t.columns.map((c, i) => (i === colIdx ? { ...c, unit: e.target.value } : c)),
                                      }))
                                    }
                                  />
                                </div>
                              </th>
                            ))}
                            <th className="w-7 p-1" />
                          </tr>
                        </thead>
                        <tbody>
                          {draft.table.rows.map((row, rowIdx) => (
                            <tr key={rowIdx} className="border-b border-border/50 last:border-0">
                              {draft.table.columns.map((col, colIdx) => (
                                <td key={col.id} className="p-1">
                                  <Input
                                    value={cellText(row[colIdx])}
                                    aria-label={`Row ${rowIdx + 1} ${col.label}`}
                                    className="h-7 text-xs"
                                    onChange={(e) =>
                                      updateTable((t) => ({
                                        ...t,
                                        rows: t.rows.map((r, ri) =>
                                          ri === rowIdx ? t.columns.map((_, ci) => (ci === colIdx ? { edit: e.target.value } : r[ci] ?? null)) : r,
                                        ),
                                      }))
                                    }
                                  />
                                </td>
                              ))}
                              <td className="p-1">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label={`Remove row ${rowIdx + 1}`}
                                  disabled={draft.table.rows.length <= 1}
                                  onClick={() =>
                                    updateTable((t) => ({ ...t, rows: t.rows.filter((_, ri) => ri !== rowIdx) }))
                                  }
                                >
                                  <Trash2 className="size-3.5" aria-hidden />
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : activeSourceChoices.length > 0 ? (
                  <Field>
                    <FieldLabel htmlFor="chart-source-choice">
                      {chartSource(draft.sourceType)?.label ?? draft.sourceType} item
                    </FieldLabel>
                    <Select
                      value={selectedChoiceIdx >= 0 ? String(selectedChoiceIdx) : ''}
                      onValueChange={updateSourceChoice}
                    >
                      <SelectTrigger id="chart-source-choice" data-testid="chart-source-choice">
                        <SelectValue placeholder="Pick a live item from this model…" />
                      </SelectTrigger>
                      <SelectContent>
                        {groupedChoices.map(([group, items]) =>
                          group ? (
                            <SelectGroup key={group}>
                              <SelectLabel>{group}</SelectLabel>
                              {items.map(({ idx, choice }) => (
                                <SelectItem key={idx} value={String(idx)}>
                                  {choice.label}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          ) : (
                            items.map(({ idx, choice }) => (
                              <SelectItem key={idx} value={String(idx)}>
                                {choice.label}
                              </SelectItem>
                            ))
                          ),
                        )}
                      </SelectContent>
                    </Select>
                    {selectedChoiceIdx < 0 && Object.keys(draft.sourceParams).length > 0 && (
                      <FieldDescription>
                        Custom source parameters from this chart are preserved until you pick another item.
                      </FieldDescription>
                    )}
                  </Field>
                ) : (
                  <Alert>
                    <AlertDescription className="text-xs">
                      This model has no items for {chartSource(draft.sourceType)?.label ?? draft.sourceType} yet. Pick another source or create a schedule first.
                    </AlertDescription>
                  </Alert>
                )}

                {sourceInspection.ok ? (
                  <p className="text-xs text-muted-foreground">
                    Live source read: {sourceInspection.rowCount} {sourceInspection.rowCount === 1 ? 'row' : 'rows'}, {columns.length} {columns.length === 1 ? 'column' : 'columns'}.
                  </p>
                ) : (
                  <p className="text-xs text-destructive">{sourceInspection.refused}</p>
                )}

                <Field>
                  <FieldLabel htmlFor="chart-title-input">Heading inside chart (optional)</FieldLabel>
                  <Input
                    id="chart-title-input"
                    value={draft.title}
                    onChange={(e) => setDraft((p) => ({ ...p, title: e.target.value }))}
                    placeholder="Shown centered at the top of the chart"
                    data-testid="chart-title-input"
                  />
                </Field>

                <Field>
                  <FieldLabel htmlFor="chart-note-input">Footnote (optional)</FieldLabel>
                  <Input
                    id="chart-note-input"
                    value={draft.note}
                    onChange={(e) => setDraft((p) => ({ ...p, note: e.target.value }))}
                    placeholder="Printed under the chart"
                    data-testid="chart-note-input"
                  />
                </Field>
              </TabsContent>

              {/* LAYERS TAB */}
              <TabsContent value="layers" className="mt-3 flex flex-col gap-3">
                {draft.layers.map((layer, idx) => {
                  const layerColumns = columnsFor(layer.source)
                  const positions = activeSpace?.positions ?? []
                  const position = layer.positionIndex ?? Math.max(0, positions.findIndex((set) => set.every((ch) => layer.fields[ch.id])))
                  const channels = positions[position] ?? []
                  return (
                  <div key={layer.id} className="flex flex-col gap-2.5 rounded-md border border-border p-3" data-testid={`chart-layer-${idx}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium">Layer {idx + 1}{draft.extraSources.length ? ` · ${layer.source}` : ''}</span>
                      {draft.layers.length > 1 && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`Remove layer ${idx + 1}`}
                          onClick={() => removeLayer(idx)}
                        >
                          <Trash2 className="size-3.5" aria-hidden />
                        </Button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor={`layer-${idx}-mark`}>Mark</FieldLabel>
                        <Select value={layer.mark} onValueChange={(mark) => {
                          const fields = { ...layer.fields }
                          if (mark !== 'band') delete fields.yTo
                          updateLayer(idx, {
                            mark,
                            fields,
                            stacked: (mark === 'bar' || mark === 'area') && layer.stacked,
                          })
                        }}>
                          <SelectTrigger id={`layer-${idx}-mark`} data-testid={`chart-layer-${idx}-mark`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {CHART_MARKS.map((m) => (
                              <SelectItem key={m} value={m}>
                                {MARK_LABELS[m] ?? m}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor={`layer-${idx}-agg`}>Aggregate duplicates</FieldLabel>
                        <Select
                          value={layer.aggregate || NONE_VALUE}
                          onValueChange={(v) => updateLayer(idx, { aggregate: v === NONE_VALUE ? '' : (v as ChartAggregate) })}
                        >
                          <SelectTrigger id={`layer-${idx}-agg`} data-testid={`chart-layer-${idx}-agg`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE_VALUE}>None (one row per X)</SelectItem>
                            {CHART_AGGREGATES.map((a) => (
                              <SelectItem key={a} value={a}>
                                {AGGREGATE_LABELS[a]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>
                    </div>

                    {positions.length > 1 && (
                      <Field>
                        <FieldLabel htmlFor={`layer-${idx}-position`}>Coordinates</FieldLabel>
                        <Select value={String(position)} onValueChange={(selected) => {
                          const positionIndex = Number(selected)
                          const next = positions[positionIndex]
                          if (!next) return
                          const fields = { ...layer.fields }
                          for (const ch of channels) if (!next.some((c) => c.id === ch.id)) delete fields[ch.id]
                          updateLayer(idx, { fields, positionIndex })
                        }}>
                          <SelectTrigger id={`layer-${idx}-position`}><SelectValue /></SelectTrigger>
                          <SelectContent>
                            {positions.map((set, i) => (
                              <SelectItem key={i} value={String(i)}>{set.map((ch) => ch.label).join(' / ')}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>
                    )}
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {channels.map((ch) => (
                        <Field key={ch.id}>
                          <FieldLabel htmlFor={`layer-${idx}-ch-${ch.id}`}>{ch.label}</FieldLabel>
                          <Select
                            value={columnValue(layer.fields[ch.id])}
                            onValueChange={(v) => updateLayerField(idx, ch.id, v)}
                          >
                            <SelectTrigger id={`layer-${idx}-ch-${ch.id}`} data-testid={`chart-layer-${idx}-ch-${ch.id}`}>
                              <SelectValue placeholder="Pick column…" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={NONE_VALUE}>— None —</SelectItem>
                              {layerColumns.map((c) => (
                                <SelectItem key={c.id} value={columnValue(c.id)}>
                                  {c.label}{c.unit ? ` (${c.unit})` : ''}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </Field>
                      ))}

                      {layer.mark === 'band' && (
                        <Field>
                          <FieldLabel htmlFor={`layer-${idx}-ch-yTo`}>Band upper edge (yTo)</FieldLabel>
                          <Select
                            value={columnValue(layer.fields.yTo)}
                            onValueChange={(v) => updateLayerField(idx, 'yTo', v)}
                          >
                            <SelectTrigger id={`layer-${idx}-ch-yTo`}>
                              <SelectValue placeholder="Pick column…" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={NONE_VALUE}>— None —</SelectItem>
                              {layerColumns.map((c) => (
                                <SelectItem key={c.id} value={columnValue(c.id)}>
                                  {c.label}{c.unit ? ` (${c.unit})` : ''}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </Field>
                      )}

                      <Field>
                        <FieldLabel htmlFor={`layer-${idx}-ch-series`}>Series (optional)</FieldLabel>
                        <Select
                          value={columnValue(layer.fields.series)}
                          onValueChange={(v) => updateLayerField(idx, 'series', v)}
                        >
                          <SelectTrigger id={`layer-${idx}-ch-series`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE_VALUE}>— Single series —</SelectItem>
                            {layerColumns.map((c) => (
                              <SelectItem key={c.id} value={columnValue(c.id)}>
                                {c.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor={`layer-${idx}-ch-label`}>Point label (optional)</FieldLabel>
                        <Select
                          value={columnValue(layer.fields.label)}
                          onValueChange={(v) => updateLayerField(idx, 'label', v)}
                        >
                          <SelectTrigger id={`layer-${idx}-ch-label`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE_VALUE}>— None —</SelectItem>
                            {layerColumns.map((c) => (
                              <SelectItem key={c.id} value={columnValue(c.id)}>
                                {c.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor={`layer-${idx}-label`}>Series label (optional)</FieldLabel>
                        <Input
                          id={`layer-${idx}-label`}
                          value={layer.label}
                          onChange={(e) => updateLayer(idx, { label: e.target.value })}
                          placeholder="Defaults to Y column"
                        />
                      </Field>

                      <Field>
                        <FieldLabel htmlFor={`layer-${idx}-named`}>Label placement</FieldLabel>
                        <Select
                          value={layer.named || AUTO_VALUE}
                          onValueChange={(v) => updateLayer(idx, { named: v === AUTO_VALUE ? '' : (v as ChartNamed) })}
                        >
                          <SelectTrigger id={`layer-${idx}-named`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={AUTO_VALUE}>Default (legend)</SelectItem>
                            {CHART_NAMED.map((n) => (
                              <SelectItem key={n} value={n}>
                                {NAMED_LABELS[n]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Field>
                    </div>

                    <div className="flex flex-wrap items-center gap-4 pt-1">
                      {(layer.mark === 'bar' || layer.mark === 'area') && (
                        <Label className="flex items-center gap-2 text-xs font-normal">
                          <Checkbox
                            checked={layer.stacked}
                            onCheckedChange={(v) => updateLayer(idx, { stacked: v === true })}
                          />
                          Stacked
                        </Label>
                      )}
                      {layer.mark === 'bar' && (
                        <Field>
                          <FieldLabel htmlFor={`layer-${idx}-values`}>Print values on bars</FieldLabel>
                          <Select value={layer.values} onValueChange={(v) => updateLayer(idx, { values: v === 'show' || v === 'hide' ? v : 'auto' })}>
                            <SelectTrigger id={`layer-${idx}-values`}><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="auto">Automatic</SelectItem>
                              <SelectItem value="show">Show</SelectItem>
                              <SelectItem value="hide">Hide</SelectItem>
                            </SelectContent>
                          </Select>
                        </Field>
                      )}
                    </div>
                  </div>
                  )
                })}

                <Button type="button" variant="outline" size="sm" disabled={draft.layers.length >= CHART_LIMITS.layers} onClick={addLayer} className="self-start" data-testid="chart-add-layer">
                  <Plus className="size-3.5" aria-hidden />
                  Add layer
                </Button>
              </TabsContent>

              {/* AXES & SIZE TAB */}
              <TabsContent value="axes" className="mt-3 flex flex-col gap-3">
                {(['x', 'y'] as const).map((axisKey) => {
                  const axis = draft[axisKey]
                  const label = axisKey.toUpperCase()
                  return (
                    <div key={axisKey} className="flex flex-col gap-2 rounded-md border border-border p-3">
                      <span className="text-xs font-medium">{label} axis</span>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <Field>
                          <FieldLabel htmlFor={`axis-${axisKey}-label`}>Label</FieldLabel>
                          <Input
                            id={`axis-${axisKey}-label`}
                            value={axis.label}
                            placeholder="Defaults to column"
                            onChange={(e) => updateAxis(axisKey, { label: e.target.value })}
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`axis-${axisKey}-scale`}>Scale</FieldLabel>
                          <Select
                            value={axis.scale || AUTO_VALUE}
                            onValueChange={(v) => updateAxis(axisKey, { scale: v === AUTO_VALUE ? '' : (v as ChartScale) })}
                          >
                            <SelectTrigger id={`axis-${axisKey}-scale`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value={AUTO_VALUE}>Auto</SelectItem>
                              {CHART_SCALES.map((s) => (
                                <SelectItem key={s} value={s}>
                                  {SCALE_LABELS[s]}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </Field>
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <Field>
                          <FieldLabel htmlFor={`axis-${axisKey}-min`}>Min</FieldLabel>
                          <Input
                            id={`axis-${axisKey}-min`}
                            value={axis.min}
                            placeholder="Auto"
                            onChange={(e) => updateAxis(axisKey, { min: e.target.value })}
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`axis-${axisKey}-max`}>Max</FieldLabel>
                          <Input
                            id={`axis-${axisKey}-max`}
                            value={axis.max}
                            placeholder="Auto"
                            onChange={(e) => updateAxis(axisKey, { max: e.target.value })}
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor={`axis-${axisKey}-step`}>Step</FieldLabel>
                          <Input
                            id={`axis-${axisKey}-step`}
                            value={axis.step}
                            placeholder="Auto"
                            onChange={(e) => updateAxis(axisKey, { step: e.target.value })}
                          />
                        </Field>
                      </div>
                    </div>
                  )
                })}

                <div className="grid grid-cols-3 gap-2.5">
                  <Field>
                    <FieldLabel htmlFor="chart-width-mm">Width (mm)</FieldLabel>
                    <Input
                      id="chart-width-mm"
                      type="number"
                      min={CHART_SIZE_MM.min}
                      max={CHART_SIZE_MM.max}
                      value={draft.widthMm}
                      onChange={(e) => setDraft((p) => ({ ...p, widthMm: e.target.value }))}
                      data-testid="chart-width-mm"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="chart-height-mm">Height (mm)</FieldLabel>
                    <Input
                      id="chart-height-mm"
                      type="number"
                      min={CHART_SIZE_MM.min}
                      max={CHART_SIZE_MM.max}
                      value={draft.heightMm}
                      onChange={(e) => setDraft((p) => ({ ...p, heightMm: e.target.value }))}
                      data-testid="chart-height-mm"
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="chart-legend-select">Legend</FieldLabel>
                    <Select
                      value={draft.legend}
                      onValueChange={(v) => setDraft((p) => ({ ...p, legend: v === 'none' ? 'none' : 'auto' }))}
                    >
                      <SelectTrigger id="chart-legend-select">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="auto">Auto</SelectItem>
                        <SelectItem value="none">Hide legend</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
              </TabsContent>
            </Tabs>

            {mode === 'create' && activeSheet && (
              <Label className="flex items-center gap-2 pt-1 text-xs font-normal">
                <Checkbox
                  checked={placeOnSheet}
                  onCheckedChange={(v) => setPlaceOnSheet(v === true)}
                  data-testid="chart-place-on-sheet"
                />
                Place on open sheet {activeSheet.number} ({activeSheet.title})
              </Label>
            )}
          </div>

          {/* Right column: Sticky live kernel preview */}
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium">Live preview</span>
              <ToggleGroup
                type="single"
                size="sm"
                value={monochrome ? 'bw' : 'color'}
                onValueChange={(v) => {
                  if (v === 'color') setMonochrome(false)
                  else if (v === 'bw') setMonochrome(true)
                }}
                aria-label="Preview ink style"
              >
                <ToggleGroupItem value="color" className="px-2 text-xs">Color</ToggleGroupItem>
                <ToggleGroupItem value="bw" className="px-2 text-xs">B&amp;W print</ToggleGroupItem>
              </ToggleGroup>
            </div>

            <ChartLivePreview
              evaluated={previewEval}
              definition={built.ok ? built.definition : null}
              validationError={built.ok ? null : built.error}
              units={units}
              monochrome={monochrome}
            />

            {saveError && saveError !== previewRefused && (
              <Alert variant="destructive" data-testid="chart-save-error">
                <AlertDescription className="text-xs">{saveError}</AlertDescription>
              </Alert>
            )}
          </div>
        </div>

        <DialogFooter className="shrink-0 border-t border-border pt-3">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!canSave}
            title={!canEdit ? blockedReason : previewRefused ?? undefined}
            onClick={handleSave}
            data-testid="chart-save-button"
          >
            {mode === 'edit' ? 'Save chart' : 'Create chart'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
