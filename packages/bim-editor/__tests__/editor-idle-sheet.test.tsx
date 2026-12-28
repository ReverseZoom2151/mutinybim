/** @jest-environment jsdom */
/** #3522: the editor root reads busy while an opened sheet is still cutting its plan, and idle once it is drawn. */
import '@testing-library/jest-dom'
import { act, render, waitFor } from '@testing-library/react'
import { DEFAULT_SETTINGS, asRevision, commandSchema, executeCommand, withUpgradePolicy, type ModelState } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { BuildingModelSurface } from '../src/editor/BuildingModelSurface'
import { ModelSession, type SessionEvents } from '../src/editor/model-session'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { TooltipProvider } from '../src/ui/tooltip'
import { clearViewBackgroundCache } from '../src/editor/views-sheets/view-backgrounds'

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

afterEach(() => {
  clearViewBackgroundCache()
  jest.restoreAllMocks()
})

function run(model: ModelState, ...cmds: Array<Record<string, unknown> & { type: string }>): ModelState {
  let cur = model
  for (const raw of cmds) {
    const res = withUpgradePolicy(() => true, () => executeCommand(cur, commandSchema.parse(raw)))
    if (!res.ok) throw new Error(`${raw.type} failed: ${res.error.message}`)
    cur = { ...res.model, revision: asRevision(cur.revision + 1) }
  }
  return cur
}

const MODEL = run(
  { modelId: 'idle-3522', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
  { type: 'create_level', levelId: 'lvl-ground', name: 'GROUND', elevationMm: 0 },
  { type: 'create_view', viewId: 'v-ground', name: 'GROUND FLOOR PLAN', viewType: 'floor_plan', props: { level: 'lvl-ground', scale: 48 } },
  { type: 'create_sheet', sheetId: 's-a101', number: 'A-101', name: 'Ground Floor Plan' },
  { type: 'place_viewport', viewportId: 'vp-1', sheetId: 's-a101', viewId: 'v-ground', center: { x: 400, y: 300 } },
)

const EMPTY_CUT = { ok: true, status: 200, text: async () => '', json: async () => ({ backgrounds: [], skipped: [] }) }

test('a sheet reads loading-sheet until its plan is cut, then idle', async () => {
  // The session opens as usual (no model server here), then hands the editor this model.
  let showModel!: () => void
  const indexReady = new Promise<void>(resolve => { showModel = resolve })
  const realOpen = ModelSession.prototype.open
  jest.spyOn(ModelSession.prototype, 'open').mockImplementation(async function (this: ModelSession, config) {
    await realOpen.call(this, config)
    const session = this as unknown as { view: ModelState | null; accepted: ModelState | null; events: SessionEvents }
    await indexReady
    session.view = MODEL
    session.accepted = MODEL
    session.events.onModel(MODEL, MODEL, null)
  })
  const waiting: Array<() => void> = []
  let hold = true
  const cut = jest.fn(() => hold ? new Promise<typeof EMPTY_CUT>((resolve) => { waiting.push(() => resolve(EMPTY_CUT)) }) : Promise.resolve(EMPTY_CUT))
  const local = createLocalEditorHost({ authorityUrl: 'ws://127.0.0.1:1/sync' })
  const host = {
    ...local,
    session: { ...local.session, openConfig: async () => ({ references: [], authority: null }) },
    data: { ...local.data, viewBackgrounds: { cut } },
  }
  const view = render(
    <MutinyThemeProvider>
      <EditorHostProvider host={host}>
        <TooltipProvider>
          <BuildingModelSurface projectId="idle-3522" projectName="Idle check" userId="u1" userName="Sam" initialView="sheet" initialSheetNumber="A-101" />
        </TooltipProvider>
      </EditorHostProvider>
    </MutinyThemeProvider>,
  )
  const root = view.getByTestId('building-model-root')
  // While the model opens the editor already says it is busy, and why.
  expect(root).toHaveAttribute('data-mutiny-idle', 'false')
  expect(root).toHaveAttribute('data-mutiny-busy', 'loading-model')

  // Opening the renderer finishes before the linked sheet's index is available.
  await waitFor(() => expect(root).toHaveAttribute('data-phase', 'ready'), { timeout: 60_000 })
  expect(root).toHaveAttribute('data-open', '3d')
  expect(root).toHaveAttribute('data-mutiny-idle', 'false')
  expect(root).toHaveAttribute('data-mutiny-busy', 'loading-sheet')
  await act(async () => { showModel() })

  await waitFor(() => expect(root).toHaveAttribute('data-open', 'sheet:s-a101'), { timeout: 60_000 })
  await waitFor(() => expect(cut).toHaveBeenCalled(), { timeout: 30_000 })
  expect(root).toHaveAttribute('data-mutiny-idle', 'false')
  expect(root).toHaveAttribute('data-mutiny-busy', 'loading-sheet')

  hold = false
  await act(async () => { for (const release of waiting.splice(0)) release() })
  await waitFor(() => expect(root).toHaveAttribute('data-mutiny-idle', 'true'), { timeout: 30_000 })
  expect(root).not.toHaveAttribute('data-mutiny-busy')
}, 120_000)
