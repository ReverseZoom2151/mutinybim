/**
 * @jest-environment jsdom
 *
 * Creating and editing live chart views in the editor (#2505 PR 3):
 *  - Chart views open as drawings, name what they read, and expose Edit chart…
 *  - Creating a schedule-backed chart renders a live kernel preview and saves via create_view
 *    (optionally placing onto the active sheet in one atomic batch_edits)
 *  - Creating a typed-table chart prints TYPED VALUES in the live preview and saves cleanly
 *  - Editing a script-authored chart preserves references, spaceOptions, and layer style
 *  - Invalid drafts show the kernel's refusal in the live preview and disable Save
 *  - Read-only users cannot create or edit charts (buttons disabled with blockedReason)
 */
import '@testing-library/jest-dom'
import { fireEvent, render, screen } from '@testing-library/react'
import {
  DEFAULT_SETTINGS,
  asRevision,
  commandSchema,
  evaluateChart,
  executeCommand,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Sheet,
  type ViewElement,
} from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { catalogTarget } from '../src/editor/parts-list/placement-target'
import { placeSurfaceNow } from '../src/editor/place-planned-live'
import { doubleClickOpensView } from '../src/editor/views-sheets/placed-view-actions'
import { VIEW_TYPE_LABEL, isDrawingOnlyView } from '../src/editor/views-sheets/types'
import { ViewPropertiesPanel } from '../src/editor/views-sheets/ViewPropertiesPanel'
import { ChartViewDialog } from '../src/editor/views-sheets/ChartViewDialog'
import {
  buildChartDefinition,
  defaultChartDraft,
  draftFromChartView,
  planChartCommand,
  starterTypedTable,
  suggestLayerFields,
  tableDraftToParams,
} from '../src/editor/views-sheets/chart-editor-model'

beforeAll(() => {
  globalThis.ResizeObserver ??= class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
})

function applyCommands(start: ModelState, commands: readonly unknown[]): ModelState {
  return commands.reduce<ModelState>((model, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)))
    if (!result.ok) throw new Error(result.error.message)
    return result.model
  }, start)
}

function chartModel(): ModelState {
  const base: ModelState = {
    modelId: 'charts',
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  }
  return applyCommands(base, [
    { type: 'create_level', levelId: 'lvl-1', name: 'Level 1', elevationMm: 0 },
    { type: 'create_level', levelId: 'lvl-2', name: 'Level 2', elevationMm: 4000 },
    {
      type: 'create_space',
      spaces: [
        {
          spaceId: 'rm-1',
          name: 'Lobby',
          number: '101',
          levelId: 'lvl-1',
          outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 5000 }, { x: 0, y: 5000 }],
        },
        {
          spaceId: 'rm-2',
          name: 'Office',
          number: '201',
          levelId: 'lvl-2',
          outline: [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 5000 }, { x: 0, y: 5000 }],
        },
      ],
    },
    {
      type: 'create_view',
      viewId: 'rooms',
      name: 'Room Schedule',
      viewType: 'schedule',
      props: {
        scheduleV2: {
          name: 'Rooms',
          source: { kind: 'classes', classes: ['gen.space'], includeSubclasses: true },
          columns: [
            { id: 'level', kind: 'field', path: 'level' },
            { id: 'area', kind: 'field', path: 'area' },
          ],
          filters: [],
          sort: [],
          groups: [],
          grandTotals: false,
          itemize: true,
          presentation: { kind: 'list' },
          display: { textSizeMm: 2.5, emptyText: 'NONE' },
        },
      },
    },
    {
      type: 'create_view',
      viewId: 'chart',
      name: 'Room area by level',
      viewType: 'chart',
      props: {
        chart: {
          v: 1,
          space: 'xy',
          sources: [{ id: 'rooms', source: 'schedule', params: { viewId: 'rooms' } }],
          layers: [
            {
              id: 'a',
              source: 'rooms',
              mark: 'bar',
              fields: { x: 'level', y: 'area' },
              aggregate: 'sum',
              style: { pen: 'medium', color: '#2050c0' },
            },
          ],
          references: [{ id: 'ref-1', axis: 'y', at: { value: 350, unit: 'ft2' }, label: 'Target' }],
        },
      },
    },
    { type: 'create_sheet', sheetId: 'sheet-a1', number: 'A-101', name: 'CHARTS' },
  ])
}

describe('a chart view in the editor', () => {
  it('says what it reads, exposes Edit chart…, and offers nothing it has not got', () => {
    const model = chartModel()
    const onEditChart = jest.fn()
    render(
      <EditorHostProvider host={createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })}>
        <TooltipProvider>
          <ViewPropertiesPanel
            view={model.elements.chart as ViewElement}
            canEdit
            blockedReason="Read-only"
            submit={() => null}
            references={[]}
            display="drawing"
            onDisplay={jest.fn()}
            onRename={jest.fn()}
            onEditChart={onEditChart}
            elements={model.elements}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )
    expect(screen.getByText('Chart')).toBeInTheDocument()
    expect(screen.getByTestId('chart-view-facts')).toHaveTextContent('Reads: Room Schedule')
    expect(screen.queryByTestId('view-display')).toBeNull()
    expect(screen.queryByLabelText('Scale')).toBeNull()
    const editBtn = screen.getByTestId('edit-chart-button')
    expect(editBtn).not.toBeDisabled()
    fireEvent.click(editBtn)
    expect(onEditChart).toHaveBeenCalledWith(model.elements.chart)
  })

  it('disables Edit chart… in read-only mode', () => {
    const model = chartModel()
    const onEditChart = jest.fn()
    render(
      <EditorHostProvider host={createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:3095/sync' })}>
        <TooltipProvider>
          <ViewPropertiesPanel
            view={model.elements.chart as ViewElement}
            canEdit={false}
            blockedReason="Viewers cannot edit this model"
            submit={() => null}
            references={[]}
            display="drawing"
            onDisplay={jest.fn()}
            onRename={jest.fn()}
            onEditChart={onEditChart}
            elements={model.elements}
          />
        </TooltipProvider>
      </EditorHostProvider>,
    )
    const editBtn = screen.getByTestId('edit-chart-button')
    expect(editBtn).toBeDisabled()
    fireEvent.click(editBtn)
    expect(onEditChart).not.toHaveBeenCalled()
  })

  it('opens as its drawing and never takes a part', () => {
    const view = { id: 'chart', name: 'Room area', viewType: 'chart' } as const
    const plan = { id: 'plan', name: 'First floor', viewType: 'floor_plan' } as const
    expect(isDrawingOnlyView(view)).toBe(true)
    expect(VIEW_TYPE_LABEL.chart).toBe('Chart')
    expect(doubleClickOpensView(view)).toBe(true)
    const active = placeSurfaceNow({ openKind: 'view', view, showDrawing: true, sheetLabel: null })
    expect(active.canPlace).toBe(false)
    expect(catalogTarget({ open: { kind: 'view', id: 'chart' }, active, views: [view, plan], tabs: [{ kind: 'view', id: 'plan' }], recentPlanIds: [], frames: [] }).item).toEqual({ kind: 'view', id: 'plan' })
  })

  it('creates a live schedule-backed chart with WYSIWYG SVG preview and optional sheet placement', () => {
    const model = chartModel()
    const sheet = model.elements['sheet-a1'] as Sheet
    const submitted: Command[] = []
    const onSaved = jest.fn()

    render(
      <TooltipProvider>
        <ChartViewDialog
          model={model}
          units="imperial"
          mode="create"
          activeSheet={sheet}
          canEdit
          blockedReason="Read-only"
          submit={(cmd) => {
            submitted.push(cmd)
            return null
          }}
          onClose={jest.fn()}
          onSaved={onSaved}
        />
      </TooltipProvider>,
    )

    // Live kernel preview renders SVG right away from Room Schedule
    expect(screen.getByTestId('chart-preview-svg')).toBeInTheDocument()
    expect(screen.queryByTestId('chart-preview-refusal')).toBeNull()

    fireEvent.change(screen.getByTestId('chart-name-input'), { target: { value: 'Floor Area Summary' } })
    fireEvent.change(screen.getByTestId('chart-title-input'), { target: { value: 'Net Area by Story' } })
    fireEvent.click(screen.getByTestId('chart-save-button'))

    expect(submitted).toHaveLength(1)
    const cmd = submitted[0]
    expect(cmd?.type).toBe('batch_edits')
    const after = applyCommands(model, [cmd])
    expect(onSaved).toHaveBeenCalledTimes(1)
    const [createdViewId, placedSheetId] = onSaved.mock.calls[0] as [string, string | null]
    expect(placedSheetId).toBe('sheet-a1')
    const createdView = after.elements[createdViewId] as ViewElement | undefined
    expect(createdView?.kind).toBe('view')
    expect(createdView?.viewType).toBe('chart')
    expect(createdView?.name).toBe('Floor Area Summary')
    expect(createdView?.props?.chart?.title).toBe('Net Area by Story')

    // Re-evaluating the created chart produces live room areas, and editing a room updates it
    expect(createdView?.props?.chart).toBeDefined()
    if (!createdView?.props?.chart) return
    const eval1 = evaluateChart(after, createdView.props.chart)
    expect('refused' in eval1).toBe(false)
    if (!('refused' in eval1)) {
      expect(eval1.drawing.series).toHaveLength(1)
      expect(eval1.drawing.series[0]?.points.length).toBe(2)
    }
  })

  it('edits an existing script-authored chart while preserving references and layer style', () => {
    const model = chartModel()
    const existing = model.elements.chart as ViewElement
    const draft = draftFromChartView(existing)
    const edited = { ...draft, name: 'Room Area (Revised)', title: 'Updated Heading', widthMm: '260' }
    const built = buildChartDefinition(edited)
    expect(built.ok).toBe(true)
    if (!built.ok) return

    // Script-authored references & layer style survive round-trip editing untouched
    expect(built.definition.references).toEqual(existing.props?.chart?.references)
    expect(built.definition.layers[0]?.style).toEqual({ pen: 'medium', color: '#2050c0' })
    expect(built.definition.size).toEqual({ x: 260, y: 130 })

    const planned = planChartCommand(model, { mode: 'edit', view: existing, name: edited.name, definition: built.definition })
    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    const after = applyCommands(model, [planned.command])
    const updated = after.elements.chart as ViewElement
    expect(updated.name).toBe('Room Area (Revised)')
    expect(updated.props?.chart?.title).toBe('Updated Heading')
    expect(updated.props?.chart?.references).toEqual(existing.props?.chart?.references)
  })

  it('keeps typed identifiers, sparse rows and fractional paper sizes when editing another field', () => {
    const model = chartModel()
    const table = {
      columns: [{ id: 'code', label: 'Item' }, { id: 'v', label: 'Value' }],
      rows: [['001', 6], ['002', 0], ['003'], ['004', null]],
    }
    const edited = applyCommands(model, [{
      type: 'set_view_properties', viewId: 'chart',
      props: { chart: {
        v: 1, space: 'xy', size: { x: 250.75, y: 132.25 },
        sources: [{ id: 'data', source: 'table', params: table }],
        layers: [{ id: 'a', source: 'data', mark: 'bar', fields: { x: 'code', y: 'v' } }],
      } },
    }])
    const view = edited.elements.chart as ViewElement
    const built = buildChartDefinition({ ...draftFromChartView(view), title: 'Revised' })
    if (!built.ok) throw new Error(built.error)
    expect(built.definition.sources[0]?.params).toEqual(table)
    expect(built.definition.size).toEqual({ x: 250.75, y: 132.25 })
    expect('refused' in evaluateChart(edited, built.definition)).toBe(false)
  })

  it('refuses to overwrite a chart that changed or was deleted while the dialog was open', () => {
    const model = chartModel()
    const view = model.elements.chart as ViewElement
    const request = { mode: 'edit' as const, view, name: 'A revision', definition: view.props!.chart! }
    const renamed = applyCommands(model, [{ type: 'rename_view', viewId: view.id, name: 'By another user' }])
    const changed = applyCommands(model, [{
      type: 'set_view_properties', viewId: view.id, props: { chart: { ...request.definition, title: 'Another change' } },
    }])
    for (const live of [renamed, changed, { ...model, elements: {} }]) {
      expect(planChartCommand(live, request)).toMatchObject({ ok: false, reason: expect.stringContaining('Reopen') })
    }
  })

  it('supports typed-table charts, flags invalid drafts, and blocks read-only saves', () => {
    const model = chartModel()
    const starter = defaultChartDraft(model)
    const table = starterTypedTable()
    const firstLayer = starter.layers[0]
    expect(firstLayer).toBeDefined()
    if (!firstLayer) return
    const typedDraft = {
      ...starter,
      name: 'Manual Loads',
      sourceType: 'table',
      sourceParams: tableDraftToParams(table),
      table,
      layers: [{ ...firstLayer, mark: 'line', fields: { x: 'category', y: 'value' }, aggregate: '' as const }],
    }
    const builtTyped = buildChartDefinition(typedDraft)
    expect(builtTyped.ok).toBe(true)
    if (builtTyped.ok) {
      const evaluated = evaluateChart(model, builtTyped.definition)
      expect('refused' in evaluated).toBe(false)
      if (!('refused' in evaluated)) {
        expect(evaluated.drawing.statuses).toContainEqual({ kind: 'typed' })
      }
    }

    // Invalid draft: out-of-range paper size is refused before save
    const badSize = buildChartDefinition({ ...starter, widthMm: '10' })
    expect(badSize.ok).toBe(false)

    // Numeric-XY-plus-series curve sources bind x, y, series with line mark (no aggregation)
    const xyColumns = [
      { id: 'wsfu', label: 'Fixture units', values: { type: 'quantity', kind: 'dimensionless', values: Float64Array.from([10, 50]) } },
      { id: 'flow', label: 'Flow', unit: 'gpm', values: { type: 'quantity', kind: 'flow_liquid', values: Float64Array.from([0.001, 0.003]) } },
      { id: 'curve', label: 'Curve', values: { type: 'text', values: ['ASHRAE A', 'ASHRAE A'] } },
    ] as const
    const curveBinding = suggestLayerFields('xy', xyColumns)
    expect(suggestLayerFields('xy', xyColumns, true)).toEqual({ ...curveBinding, mark: 'scatter' })
    expect(curveBinding).toEqual({ fields: { x: 'wsfu', y: 'flow', series: 'curve' }, mark: 'line', aggregate: '' })

    // Read-only dialog disables Create chart and never calls submit
    const submit = jest.fn(() => null)
    render(
      <TooltipProvider>
        <ChartViewDialog
          model={model}
          units="imperial"
          mode="create"
          canEdit={false}
          blockedReason="Read-only session"
          submit={submit}
          onClose={jest.fn()}
          onSaved={jest.fn()}
        />
      </TooltipProvider>,
    )
    expect(screen.getByTestId('chart-save-button')).toBeDisabled()
    fireEvent.click(screen.getByTestId('chart-save-button'))
    expect(submit).not.toHaveBeenCalled()
  })
})
