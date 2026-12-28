/** @jest-environment jsdom */
/** #3522: the editor says when it is idle, so a screen check waits for it instead of sleeping. */
import type { ReactElement } from 'react'
import { act, render } from '@testing-library/react'
import { EDITOR_BUSY_REASONS, editorIdle, editorIdleAttributes, type EditorBusyReason, type EditorIdleSignals } from '../src/editor/editor-idle/editor-idle'
import { connectionProblem, MODEL_VIEW_ONLY } from '../src/editor/operator-messages'
import { clientOnly } from '../src/client-only'
import { EditorBusyMark, EditorBusyMarks, EditorBusyMarksProvider, useEditorBusyMarks, useFontsLoading } from '../src/editor/editor-idle/busy-marks'

const settled: EditorIdleSignals = {
  modelPhase: '',
  loadFailed: false,
  connection: 'live',
  problem: null,
  editPaused: null,
  save: { pending: 0, retrying: 0, message: null },
  initialRestore: null,
  drawingViewsLoading: false,
  openKind: 'other',
  referencesLoading: false,
  fontsLoading: false,
  marks: new Set(),
}

describe('editorIdle', () => {
  it('is idle for a normal 3D open with no pending restore', () => {
    expect(editorIdle(settled)).toEqual({ idle: true, reason: null })
    expect(editorIdle({ ...settled, editPaused: MODEL_VIEW_ONLY })).toEqual({ idle: true, reason: null })
    expect(editorIdle({ ...settled, connection: 'read_only' })).toEqual({ idle: true, reason: null })
  })

  it.each<[EditorBusyReason, Partial<EditorIdleSignals>]>([
    ['loading-model', { modelPhase: 'Opening the model…' }],
    ['connecting', { connection: 'connecting' }],
    ['connecting', { connection: 'catching_up' }],
    ['connecting', { connection: 'offline' }],
    ['connecting', { problem: connectionProblem('quiet') }],
    ['connecting', { editPaused: 'Checking permissions' }],
    ['connecting', { connection: 'denied' }],
    ['saving', { connection: 'degraded' }],
    ['loading-sheet', { initialRestore: 'sheet' }],
    ['drawing', { initialRestore: 'view' }],
    ['saving', { save: { pending: 2, retrying: 0, message: null } }],
    ['saving', { save: { pending: 0, retrying: 1, message: 'Not saved yet' } }],
    ['saving', { save: { pending: 0, retrying: 0, message: 'Waiting', unconfirmed: true } }],
    ['loading-sheet', { drawingViewsLoading: true, openKind: 'sheet' }],
    ['drawing', { drawingViewsLoading: true, openKind: 'view' }],
    ['opening-panel', { marks: new Set<EditorBusyReason>(['opening-panel']) }],
    ['loading-3d', { referencesLoading: true }],
    ['fonts', { fontsLoading: true }],
  ])('says %s', (reason, change) => {
    expect(editorIdle({ ...settled, ...change })).toEqual({ idle: false, reason })
  })

  it('names the first reason when several apply', () => {
    expect(editorIdle({ ...settled, fontsLoading: true, drawingViewsLoading: true, openKind: 'sheet', save: { pending: 1, retrying: 0, message: null } })).toEqual({ idle: false, reason: 'saving' })
    expect(editorIdle({ ...settled, fontsLoading: true, marks: new Set<EditorBusyReason>(['fonts', 'opening-panel']) })).toEqual({ idle: false, reason: 'opening-panel' })
  })

  it('counts a failed open as settled: the error page is what there is to see', () => {
    expect(editorIdle({ ...settled, loadFailed: true, initialRestore: 'sheet', connection: 'offline', modelPhase: 'Opening the model…' })).toEqual({ idle: true, reason: null })
  })

  it('writes plain attributes, with a reason only while busy', () => {
    expect(editorIdleAttributes({ idle: true, reason: null })).toEqual({ 'data-mutiny-idle': 'true' })
    expect(editorIdleAttributes({ idle: false, reason: 'fonts' })).toEqual({ 'data-mutiny-idle': 'false', 'data-mutiny-busy': 'fonts' })
    expect(new Set(EDITOR_BUSY_REASONS).size).toBe(EDITOR_BUSY_REASONS.length)
  })
})

describe('busy marks', () => {
  it('holds a reason until every holder lets go, and a second release changes nothing', () => {
    const marks = new EditorBusyMarks()
    const a = marks.hold('opening-panel')
    const b = marks.hold('opening-panel')
    a()
    a()
    expect([...marks.current()]).toEqual(['opening-panel'])
    b()
    expect(marks.current().size).toBe(0)
  })

  it('holds a reason while a mark is mounted inside the editor, and nothing outside one', () => {
    const marks = new EditorBusyMarks()
    function Shown() {
      const held = useEditorBusyMarks(marks)
      return <span data-testid="held">{[...held].join(',')}</span>
    }
    const view = render(
      <EditorBusyMarksProvider marks={marks}>
        <EditorBusyMark reason="opening-panel" />
        <Shown />
      </EditorBusyMarksProvider>,
    )
    expect(view.getByTestId('held').textContent).toBe('opening-panel')
    view.rerender(
      <EditorBusyMarksProvider marks={marks}>
        <Shown />
      </EditorBusyMarksProvider>,
    )
    expect(view.getByTestId('held').textContent).toBe('')
    expect(() => render(<EditorBusyMark reason="opening-panel" />)).not.toThrow()
  })

  it('holds opening-panel while an on-demand editor part is still loading its code', async () => {
    const marks = new EditorBusyMarks()
    let arrive!: (part: { default: () => ReactElement }) => void
    const Part = clientOnly(() => new Promise<{ default: () => ReactElement }>((resolve) => { arrive = resolve }), { loading: () => <span>Loading the part…</span> })
    const view = render(
      <EditorBusyMarksProvider marks={marks}>
        <Part />
      </EditorBusyMarksProvider>,
    )
    expect(await view.findByText('Loading the part…')).toBeTruthy()
    expect([...marks.current()]).toEqual(['opening-panel'])
    await act(async () => { arrive({ default: () => <span>The part</span> }) })
    expect(await view.findByText('The part')).toBeTruthy()
    expect(marks.current().size).toBe(0)
  })

  it('follows the page fonts while they load', () => {
    const listeners = new Map<string, () => void>()
    const fonts = {
      status: 'loading',
      addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
    }
    Object.defineProperty(document, 'fonts', { value: fonts, configurable: true })
    try {
      function Fonts() {
        return <span data-testid="fonts">{String(useFontsLoading())}</span>
      }
      const view = render(<Fonts />)
      expect(view.getByTestId('fonts').textContent).toBe('true')
      fonts.status = 'loaded'
      act(() => listeners.get('loadingdone')?.())
      expect(view.getByTestId('fonts').textContent).toBe('false')
      view.unmount()
      expect(listeners.size).toBe(0)
    } finally {
      delete (document as { fonts?: unknown }).fonts
    }
  })
})
