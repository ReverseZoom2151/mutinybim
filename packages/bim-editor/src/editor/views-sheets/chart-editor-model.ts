// SPDX-License-Identifier: Apache-2.0
import {
  CHART_SIZE_MM,
  chartDefinitionSchema,
  chartSource,
  chartSources,
  chartSpace,
  chartSpaces,
  type ChartAggregate,
  type ChartAxisDefinition,
  type ChartColumn,
  type ChartDefinition,
  type ChartLayer,
  type ChartMark,
  type ChartNamed,
  type ChartParams,
  type ChartReference,
  type ChartScale,
  type ChartSourceChoice,
  type ChartStatus,
  type Command,
  type ModelState,
  type Sheet,
  type ViewCommand,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { freeSpotOnSheet, sheetSpotOf } from '../schedules/new-schedule-plan'
import { newId } from './types'

/**
 * Pure draft state and command planner for creating and editing live chart views (#2505 PR 3).
 * Uses only `@permitzip/bim-kernel`'s registered chart sources, spaces and schema — zero trade
 * hardcoding, and preserves advanced fields (references, spaceOptions, extra sources, layer styles)
 * when editing a script-authored chart.
 */

export interface TypedTableColumnDraft {
  readonly id: string
  readonly label: string
  readonly unit: string
}

// Keep saved cell types until an edit. A text identifier such as "001" must never
// become a quantity when changing a title or a different cell.
type DraftCell = string | number | null | { readonly edit: string }

export function cellText(cell: DraftCell | undefined): string {
  if (cell == null) return ''
  return typeof cell === 'object' ? cell.edit : String(cell)
}

export interface TypedTableDraft {
  readonly columns: readonly TypedTableColumnDraft[]
  readonly rows: readonly (readonly DraftCell[])[]
}

export interface ChartLayerDraft {
  readonly id: string
  readonly source: string
  readonly mark: string
  /** Chosen position channels while some of their fields are still blank. */
  readonly positionIndex?: number
  readonly fields: Readonly<Record<string, string>>
  readonly aggregate: ChartAggregate | ''
  readonly stacked: boolean
  readonly values: 'auto' | 'show' | 'hide'
  readonly order: '' | 'x' | 'rows'
  readonly label: string
  readonly named: ChartNamed | ''
  /** Preserved verbatim from existing charts when editing. */
  readonly style?: ChartLayer['style']
}

export interface ChartAxisDraft {
  readonly label: string
  readonly scale: ChartScale | ''
  readonly min: string
  readonly max: string
  readonly step: string
  readonly unit: string
}

export interface ChartEditorDraft {
  readonly name: string
  readonly title: string
  readonly note: string
  readonly space: string
  readonly spaceOptions?: ChartParams
  readonly primarySourceId: string
  readonly sourceType: string
  readonly sourceParams: Readonly<Record<string, unknown>>
  readonly table: TypedTableDraft
  /** Additional sources kept intact when editing a multi-source script chart. */
  readonly extraSources: readonly ChartDefinition['sources'][number][]
  readonly layers: readonly ChartLayerDraft[]
  readonly references?: readonly ChartReference[]
  readonly x: ChartAxisDraft
  readonly y: ChartAxisDraft
  readonly legend: 'auto' | 'none'
  readonly widthMm: string
  readonly heightMm: string
}

export const EMPTY_AXIS_DRAFT: ChartAxisDraft = {
  label: '',
  scale: '',
  min: '',
  max: '',
  step: '',
  unit: '',
}

export function starterTypedTable(): TypedTableDraft {
  return {
    columns: [
      { id: 'category', label: 'Category', unit: '' },
      { id: 'value', label: 'Value', unit: '' },
    ],
    rows: [
      ['Level 1', 120],
      ['Level 2', 185],
      ['Level 3', 140],
    ],
  }
}

function parseCellValue(raw: string): string | number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^0\d/.test(trimmed)) return trimmed
  const num = Number(trimmed)
  if (Number.isFinite(num) && /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(trimmed)) return num
  return trimmed
}

export function tableDraftToParams(table: TypedTableDraft): Readonly<Record<string, unknown>> {
  const columns = table.columns.map((c, idx) => {
    const id = c.id.trim() || `col_${idx + 1}`
    const label = c.label.trim() || id
    const unit = c.unit.trim()
    return unit ? { id, label, unit } : { id, label }
  })
  const rows = table.rows.map((r) => r.map((v) => v && typeof v === 'object' ? parseCellValue(v.edit) : v))
  return { columns, rows }
}

export function tableDraftFromParams(params: Readonly<Record<string, unknown>> | undefined): TypedTableDraft {
  const rawCols = Array.isArray(params?.columns) ? params.columns : []
  const rawRows = Array.isArray(params?.rows) ? params.rows : []
  const columns: TypedTableColumnDraft[] = rawCols.map((col, idx) => {
    const rec = col && typeof col === 'object' ? (col as Record<string, unknown>) : {}
    return {
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id : `col_${idx + 1}`,
      label: typeof rec.label === 'string' && rec.label.trim() ? rec.label : `Column ${idx + 1}`,
      unit: typeof rec.unit === 'string' ? rec.unit : '',
    }
  })
  const rows = rawRows.map((row) =>
    Array.isArray(row) ? row.map((v: unknown) => typeof v === 'string' || typeof v === 'number' ? v : null) : [],
  )
  return { columns, rows }
}

export interface SourceInspection {
  readonly ok: true
  readonly hasElementRows: boolean
  readonly columns: readonly ChartColumn[]
  readonly rowCount: number
  readonly status: ChartStatus
}

export interface SourceInspectionError {
  readonly ok: false
  readonly refused: string
}

/** Read columns and live status for a draft source directly through `@permitzip/bim-kernel`. */
export function inspectChartSource(
  model: ModelState,
  sourceType: string,
  params: Readonly<Record<string, unknown>>,
): SourceInspection | SourceInspectionError {
  const src = chartSource(sourceType)
  if (!src) return { ok: false, refused: `Chart source "${sourceType}" is not registered in this model.` }
  const result = src.read(model, params)
  if ('refused' in result) return { ok: false, refused: result.refused }
  return { ok: true, hasElementRows: result.elementIds?.some(Boolean) ?? false, columns: result.columns, rowCount: result.rowCount, status: result.status }
}

/** Pick sensible default channel-to-column bindings for a space given a source's live columns. */
export function suggestLayerFields(
  spaceId: string,
  columns: readonly ChartColumn[],
  hasElementRows = false,
): { readonly fields: Record<string, string>; readonly mark: ChartMark; readonly aggregate: ChartAggregate | '' } {
  const space = chartSpace(spaceId)
  const firstPos = space?.positions[0] ?? [
    { id: 'x', label: 'X' },
    { id: 'y', label: 'Y' },
  ]
  const fields: Record<string, string> = {}

  if (spaceId === 'xy') {
    const textCol = columns.find((c) => c.values.type === 'text')
    const numCols = columns.filter((c) => c.values.type === 'quantity')
    // Numeric-XY curve sources lead with two quantity columns (e.g. WSFU + flow, flow + head loss, head + capacity)
    // and use a trailing text column to split curves into series.
    if (columns[0]?.values.type === 'quantity' && columns[1]?.values.type === 'quantity') {
      fields.x = columns[0].id
      fields.y = columns[1].id
      if (textCol) fields.series = textCol.id
      // Rows linked to separate elements are observations. Connecting them implies a curve between unrelated objects.
      return { fields, mark: hasElementRows ? 'scatter' : 'line', aggregate: '' }
    }
    if (textCol && numCols[0]) {
      fields.x = textCol.id
      fields.y = numCols[0].id
      return { fields, mark: 'bar', aggregate: 'sum' }
    }
    if (numCols.length >= 2 && numCols[0] && numCols[1]) {
      fields.x = numCols[0].id
      fields.y = numCols[1].id
      return { fields, mark: 'line', aggregate: '' }
    }
    if (columns[0]) fields.x = columns[0].id
    if (columns[1]) fields.y = columns[1].id
    else if (columns[0]) fields.y = columns[0].id
    return { fields, mark: 'bar', aggregate: columns[0]?.values.type === 'text' ? 'count' : '' }
  }

  // Non-xy space (e.g. psychrometric chart): match position channels by id or quantity kind first.
  const used = new Set<string>()
  for (const ch of firstPos) {
    const exactId = columns.find((c) => !used.has(c.id) && c.id === ch.id)
    const kindMatch = !exactId && ch.kind
      ? columns.find((c) => !used.has(c.id) && c.values.type === 'quantity' && c.values.kind === ch.kind)
      : undefined
    const fallback = !exactId && !kindMatch ? columns.find((c) => !used.has(c.id)) : undefined
    const picked = exactId ?? kindMatch ?? fallback
    if (picked) {
      fields[ch.id] = picked.id
      used.add(picked.id)
    }
  }
  const labelCol = columns.find((c) => !used.has(c.id) && c.values.type === 'text')
  if (labelCol) fields.label = labelCol.id
  return { fields, mark: 'line', aggregate: '' }
}

/** Pick all available choices for a source, plus the default params when switching to that source. */
export function choicesForSource(model: ModelState, sourceType: string): readonly ChartSourceChoice[] {
  const src = chartSource(sourceType)
  if (!src) return []
  return src.choices(model)
}

/** Build an initial create-chart draft from the model's live schedules, add-on sources, or a starter table. */
export function defaultChartDraft(model: ModelState): ChartEditorDraft {
  const sources = chartSources()
  const spaces = chartSpaces()
  const defaultSpace = spaces.some((s) => s.id === 'xy') ? 'xy' : (spaces[0]?.id ?? 'xy')

  const scheduleChoices = choicesForSource(model, 'schedule')
  let sourceType = 'table'
  let sourceParams: Readonly<Record<string, unknown>> = tableDraftToParams(starterTypedTable())
  let name = 'New chart'

  if (scheduleChoices[0]) {
    sourceType = 'schedule'
    sourceParams = scheduleChoices[0].params
    name = `${scheduleChoices[0].label} chart`
  } else {
    const firstChoiceSource = sources.find((s) => s.id !== 'table' && s.choices(model).length > 0)
    const firstChoice = firstChoiceSource?.choices(model)[0]
    if (firstChoiceSource && firstChoice) {
      sourceType = firstChoiceSource.id
      sourceParams = firstChoice.params
      name = `${firstChoice.label} chart`
    }
  }

  const inspected = inspectChartSource(model, sourceType, sourceParams)
  const columns = inspected.ok ? inspected.columns : []
  const suggested = suggestLayerFields(defaultSpace, columns, inspected.ok && inspected.hasElementRows)

  return {
    name,
    title: '',
    note: '',
    space: defaultSpace,
    primarySourceId: 'data',
    sourceType,
    sourceParams,
    table: sourceType === 'table' ? tableDraftFromParams(sourceParams) : starterTypedTable(),
    extraSources: [],
    layers: [
      {
        id: 'layer-1',
        source: 'data',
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
    x: EMPTY_AXIS_DRAFT,
    y: EMPTY_AXIS_DRAFT,
    legend: 'auto',
    widthMm: String(CHART_SIZE_MM.default.x),
    heightMm: String(CHART_SIZE_MM.default.y),
  }
}

function axisToDraft(axis: ChartAxisDefinition | undefined): ChartAxisDraft {
  if (!axis) return EMPTY_AXIS_DRAFT
  return {
    label: axis.label ?? '',
    scale: axis.scale ?? '',
    min: axis.min === undefined ? '' : String(axis.min),
    max: axis.max === undefined ? '' : String(axis.max),
    step: axis.step === undefined ? '' : String(axis.step),
    unit: axis.unit ?? '',
  }
}

/** Hydrate an editable draft from an existing chart view without losing advanced fields. */
export function draftFromChartView(view: ViewElement): ChartEditorDraft {
  const def = view.props?.chart
  if (!def) {
    return {
      name: view.name,
      title: '',
      note: '',
      space: 'xy',
      primarySourceId: 'data',
      sourceType: 'table',
      sourceParams: tableDraftToParams(starterTypedTable()),
      table: starterTypedTable(),
      extraSources: [],
      layers: [
        {
          id: 'layer-1',
          source: 'data',
          mark: 'bar',
          fields: { x: 'category', y: 'value' },
          aggregate: '',
          stacked: false,
          values: 'auto',
          order: '',
          label: '',
          named: '',
        },
      ],
      x: EMPTY_AXIS_DRAFT,
      y: EMPTY_AXIS_DRAFT,
      legend: 'auto',
      widthMm: String(CHART_SIZE_MM.default.x),
      heightMm: String(CHART_SIZE_MM.default.y),
    }
  }
  const primary = def.sources[0]
  const primarySourceId = primary?.id ?? 'data'
  const sourceType = primary?.source ?? 'table'
  const sourceParams = (primary?.params ?? {}) as Readonly<Record<string, unknown>>
  const size = def.size ?? CHART_SIZE_MM.default

  return {
    name: view.name,
    title: def.title ?? '',
    note: def.note ?? '',
    space: def.space,
    ...(def.spaceOptions ? { spaceOptions: def.spaceOptions } : {}),
    primarySourceId,
    sourceType,
    sourceParams,
    table: sourceType === 'table' ? tableDraftFromParams(sourceParams) : starterTypedTable(),
    extraSources: def.sources.slice(1),
    layers: def.layers.map((l) => ({
      id: l.id,
      source: l.source,
      mark: l.mark,
      fields: { ...l.fields },
      aggregate: l.aggregate ?? '',
      stacked: l.stacked === true,
      values: l.values === true ? 'show' : l.values === false ? 'hide' : 'auto',
      order: l.order ?? '',
      label: l.label ?? '',
      named: l.named ?? '',
      ...(l.style ? { style: l.style } : {}),
    })),
    ...(def.references ? { references: def.references } : {}),
    x: axisToDraft(def.axes?.x),
    y: axisToDraft(def.axes?.y),
    legend: def.legend ?? 'auto',
    widthMm: String(size.x),
    heightMm: String(size.y),
  }
}

function parseOptionalNumber(raw: string, label: string): { readonly ok: true; readonly value: number | undefined } | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: undefined }
  const n = Number(trimmed)
  if (!Number.isFinite(n)) return { ok: false, error: `${label} must be a number.` }
  return { ok: true, value: n }
}

function axisFromDraft(draft: ChartAxisDraft, axisName: string): { readonly ok: true; readonly value: ChartAxisDefinition | undefined } | { readonly ok: false; readonly error: string } {
  const min = parseOptionalNumber(draft.min, `${axisName} minimum`)
  if (!min.ok) return min
  const max = parseOptionalNumber(draft.max, `${axisName} maximum`)
  if (!max.ok) return max
  const step = parseOptionalNumber(draft.step, `${axisName} step`)
  if (!step.ok) return step

  const out: Record<string, unknown> = {}
  if (draft.label.trim()) out.label = draft.label.trim()
  if (draft.scale) out.scale = draft.scale
  if (min.value !== undefined) out.min = min.value
  if (max.value !== undefined) out.max = max.value
  if (step.value !== undefined) out.step = step.value
  if (draft.unit.trim()) out.unit = draft.unit.trim()
  return { ok: true, value: Object.keys(out).length > 0 ? (out as ChartAxisDefinition) : undefined }
}

/** Convert an editor draft to a validated kernel `ChartDefinition`, or return a plain error. */
export function buildChartDefinition(
  draft: ChartEditorDraft,
): { readonly ok: true; readonly definition: ChartDefinition } | { readonly ok: false; readonly error: string } {
  const xAxis = axisFromDraft(draft.x, 'X axis')
  if (!xAxis.ok) return xAxis
  const yAxis = axisFromDraft(draft.y, 'Y axis')
  if (!yAxis.ok) return yAxis

  const width = parseOptionalNumber(draft.widthMm, 'Chart width')
  if (!width.ok) return width
  const height = parseOptionalNumber(draft.heightMm, 'Chart height')
  if (!height.ok) return height

  const primaryParams = draft.sourceType === 'table' ? tableDraftToParams(draft.table) : draft.sourceParams
  const sources = [
    {
      id: draft.primarySourceId,
      source: draft.sourceType,
      ...(Object.keys(primaryParams).length > 0 ? { params: primaryParams } : {}),
    },
    ...draft.extraSources,
  ]

  const layers = draft.layers.map((l) => {
    const cleanFields: Record<string, string> = {}
    for (const [ch, col] of Object.entries(l.fields)) {
      if (col.trim()) cleanFields[ch] = col.trim()
    }
    return {
      id: l.id,
      source: l.source || draft.primarySourceId,
      mark: l.mark,
      fields: cleanFields,
      ...(l.aggregate ? { aggregate: l.aggregate } : {}),
      ...(l.stacked ? { stacked: true } : {}),
      ...(l.values === 'show' ? { values: true } : l.values === 'hide' ? { values: false } : {}),
      ...(l.order ? { order: l.order } : {}),
      ...(l.label.trim() ? { label: l.label.trim() } : {}),
      ...(l.named ? { named: l.named } : {}),
      ...(l.style ? { style: l.style } : {}),
    }
  })

  const raw: Record<string, unknown> = {
    v: 1,
    space: draft.space,
    ...(draft.spaceOptions ? { spaceOptions: draft.spaceOptions } : {}),
    sources,
    layers,
    ...(draft.references && draft.references.length > 0 ? { references: draft.references } : {}),
    ...(xAxis.value || yAxis.value
      ? { axes: { ...(xAxis.value ? { x: xAxis.value } : {}), ...(yAxis.value ? { y: yAxis.value } : {}) } }
      : {}),
    ...(draft.title.trim() ? { title: draft.title.trim() } : {}),
    ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
    ...(draft.legend === 'none' ? { legend: 'none' } : {}),
    size: {
      x: width.value ?? CHART_SIZE_MM.default.x,
      y: height.value ?? CHART_SIZE_MM.default.y,
    },
  }

  const parsed = chartDefinitionSchema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const where = first?.path.length ? `${first.path.join('.')}: ` : ''
    return { ok: false, error: `${where}${first?.message ?? 'Check the chart settings.'}` }
  }
  return { ok: true, definition: parsed.data }
}

export type PlannedChartSave =
  | { readonly ok: true; readonly command: Command; readonly label: string; readonly viewId: string; readonly sheetId: string | null }
  | { readonly ok: false; readonly reason: string }

/** Build the atomic kernel command to create or update a chart view (plus optional sheet placement on create). */
export function planChartCommand(
  model: ModelState,
  input:
    | {
        readonly mode: 'create'
        readonly name: string
        readonly definition: ChartDefinition
        readonly viewId?: string
        readonly viewportId?: string
        readonly sheet?: Sheet | null
      }
    | {
        readonly mode: 'edit'
        readonly view: ViewElement
        readonly name: string
        readonly definition: ChartDefinition
      },
): PlannedChartSave {
  const name = input.name.trim()
  if (!name) return { ok: false, reason: 'Give the chart a name.' }

  const chartPayload = chartDefinitionSchema.parse(JSON.parse(JSON.stringify(input.definition)))

  if (input.mode === 'create') {
    const viewId = input.viewId ?? newId('view')
    const createCmd: ViewCommand = {
      type: 'create_view',
      viewId,
      name,
      viewType: 'chart',
      props: { chart: chartPayload },
    }
    if (input.sheet) {
      const size = input.definition.size ?? CHART_SIZE_MM.default
      const spot = sheetSpotOf(input.sheet)
      const center = freeSpotOnSheet(model, spot, size)
      const placeCmd: ViewCommand = {
        type: 'place_viewport',
        viewportId: input.viewportId ?? newId('vp'),
        sheetId: input.sheet.id,
        viewId,
        center,
      }
      return {
        ok: true,
        command: { type: 'batch_edits', label: `Create chart ${name} on ${input.sheet.number}`, commands: [createCmd, placeCmd] },
        label: `create chart ${name}`,
        viewId,
        sheetId: input.sheet.id,
      }
    }
    return { ok: true, command: createCmd, label: `create chart ${name}`, viewId, sheetId: null }
  }

  // The draft belongs to the chart that was opened, not a later replacement.
  const live = model.elements[input.view.id]
  if (live?.kind !== 'view' || live.viewType !== 'chart' || live.name !== input.view.name ||
    JSON.stringify(live.props?.chart) !== JSON.stringify(input.view.props?.chart)) {
    return { ok: false, reason: 'This chart changed or was removed. Reopen it to edit the latest version.' }
  }
  const setPropsCmd: ViewCommand = {
    type: 'set_view_properties',
    viewId: input.view.id,
    props: { chart: chartPayload },
  }
  if (name !== input.view.name) {
    const renameCmd: ViewCommand = { type: 'rename_view', viewId: input.view.id, name }
    return {
      ok: true,
      command: { type: 'batch_edits', label: `Edit chart ${name}`, commands: [renameCmd, setPropsCmd] },
      label: `edit chart ${name}`,
      viewId: input.view.id,
      sheetId: null,
    }
  }
  return { ok: true, command: setPropsCmd, label: `edit chart ${name}`, viewId: input.view.id, sheetId: null }
}
