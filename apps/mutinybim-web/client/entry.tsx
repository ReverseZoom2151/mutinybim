/**
 * The editor page of the hosted app: the full Building Model editor against
 * this app's model server, under a slim bar with the way back to the model
 * list, Ask AI (the person's own key, browser to provider) and, when the
 * deployment has one, the quote link. Package imports only.
 */
import { StrictMode, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { Badge, Button, Card, CardDescription, CardTitle, MutinyThemeProvider, Spinner, Textarea, ThemeToggle, isMutinyColorScheme, useMutinyPortalContainer, type ColorSchemeAdapter, type MutinyColorScheme, type MutinyThemeOverrides } from '@permitzip/bim-ui'
import { EditorHostProvider } from '@permitzip/bim-editor/host'
import { createLocalEditorHost, createLocalShellHost } from '@permitzip/bim-editor/host/local'
import { PortalContainerProvider } from '@permitzip/bim-editor/ui/overlay-boundary'
import { TooltipProvider } from '@permitzip/bim-editor/ui/tooltip'
import { BuildingModelSurface, type BuildingModelView } from '@permitzip/bim-editor/editor/BuildingModelSurface'
import { mutinyToShadcnVars } from '../../../packages/bim-editor/demo/theme'
import { registerOptInAddOns } from '../../../packages/bim-editor/demo/opt-in-addons'

registerOptInAddOns()
import { AiError, providerName, readAiSettings } from './ai'
import { askAboutModel } from './ask-model'
import { ApprovalNotices } from './ApprovalNotices'
import { Reviews } from './Reviews'

interface PageData {
  readonly modelId: string
  readonly modelName: string
  readonly userId: string
  readonly displayName: string
  readonly quoteLabel: string | null
  readonly reviewsEnabled?: boolean
  /** owner, edit or view (view: the model server refuses edits). */
  readonly access: 'owner' | 'edit' | 'view'
  /** Whose model it is, when it was shared with this person. */
  readonly owner: string | null
  readonly colorScheme: MutinyColorScheme
}

function readPageData(): PageData {
  const el = document.getElementById('mutinybim-page')
  if (!el?.textContent) throw new Error('[mutinybim-web] the editor page has no page data')
  const parsed: unknown = JSON.parse(el.textContent)
  if (typeof parsed !== 'object' || parsed === null) throw new Error('[mutinybim-web] the editor page data is not an object')
  const p = parsed as Record<string, unknown>
  const text = (key: string) => {
    const value = p[key]
    if (typeof value !== 'string') throw new Error(`[mutinybim-web] the editor page data has no ${key}`)
    return value
  }
  const access = p.access === 'edit' || p.access === 'view' ? p.access : 'owner'
  return {
    modelId: text('modelId'),
    modelName: text('modelName'),
    userId: text('userId'),
    displayName: text('displayName'),
    quoteLabel: typeof p.quoteLabel === 'string' ? p.quoteLabel : null,
    reviewsEnabled: p.reviewsEnabled === true,
    access,
    owner: typeof p.owner === 'string' ? p.owner : null,
    colorScheme: isMutinyColorScheme(p.colorScheme) ? p.colorScheme : 'system',
  }
}

const data = readPageData()
const THEME: MutinyThemeOverrides = {
  brand: { logoUrl: '/assets/bim-ui/mutiny-logo.png', iconUrl: '/assets/bim-ui/mutiny-icon.svg' },
}
const params = new URLSearchParams(window.location.search)
const viewParam = params.get('view')
const initialView: BuildingModelView = viewParam === '3d' || viewParam === 'sheet' ? viewParam : 'plan'
const authorityUrl = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/sync`
const localHost = createLocalEditorHost({
  authorityUrl,
  userId: data.userId,
  displayName: data.displayName,
  token: 'session',
  connectHint: 'Connect your own AI assistant to this model: Connect an assistant, in the bar above.',
})
const host = {
  ...localHost,
  shell: createLocalShellHost({ connectAgentHref: '/connect' }),
  capabilities: { ...localHost.capabilities, hostName: 'MutinyBIM' },
}

/** The theme choice is kept in the account, so the model list and the editor agree. */
const schemeAdapter: ColorSchemeAdapter = {
  get: () => data.colorScheme,
  set: async (scheme) => {
    const response = await fetch('/settings/scheme', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scheme }) })
    if (!response.ok) throw new Error(response.status === 401 ? 'You are signed out, so the theme was not saved.' : 'The theme could not be saved. Try again.')
    document.documentElement.setAttribute('data-mutiny-scheme', scheme)
  },
}

type AskState =
  | { kind: 'idle' }
  | { kind: 'asking'; text: string }
  | { kind: 'answer'; text: string; stopped: boolean }
  | { kind: 'error'; text: string; partial: string }

function AskAiPanel({ onClose }: { readonly onClose: () => void }) {
  const [settings] = useState(() => readAiSettings())
  const [question, setQuestion] = useState('')
  const [state, setState] = useState<AskState>({ kind: 'idle' })
  const abort = useRef<AbortController | null>(null)
  const input = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    input.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      abort.current?.abort()
    }
  }, [onClose])

  const submit = useCallback(async () => {
    if (!settings || !question.trim()) return
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    let soFar = ''
    setState({ kind: 'asking', text: '' })
    try {
      const text = await askAboutModel(settings, {
        modelId: data.modelId,
        modelName: data.modelName,
        question: question.trim(),
        signal: controller.signal,
        onText: (_delta, all) => {
          soFar = all
          if (abort.current === controller) setState({ kind: 'asking', text: all })
        },
      })
      if (abort.current === controller) setState({ kind: 'answer', text, stopped: false })
    } catch (err) {
      if (abort.current !== controller && controller.signal.aborted) return
      if (err instanceof DOMException && err.name === 'AbortError') {
        setState(soFar ? { kind: 'answer', text: soFar, stopped: true } : { kind: 'idle' })
        return
      }
      if (!(err instanceof AiError)) console.error('[mutinybim-web] Ask AI failed', err)
      setState({ kind: 'error', text: err instanceof AiError ? err.message : 'Asking failed for a reason this page can\'t name. Try again.', partial: soFar })
    }
  }, [question, settings])

  const shown = state.kind === 'asking' || state.kind === 'answer' ? state.text : state.kind === 'error' ? state.partial : ''

  return (
    <Card role="dialog" aria-label="Ask AI" data-testid="ask-ai-panel" className="fixed top-13 right-3 z-[2147483000] max-h-[calc(100dvh-70px)] w-[min(420px,calc(100vw-24px))] gap-3 overflow-auto shadow-xl">
      <div className="flex items-center">
        <CardTitle className="text-base">Ask AI</CardTitle>
        <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={onClose} aria-label="Close Ask AI">
          Close
        </Button>
      </div>
      {!settings ? (
        <CardDescription>
          No AI key in this browser yet. This app pays for no AI: add your own Claude, ChatGPT, Grok or OpenRouter key in <a className="underline" href="/settings#ai">Settings → Your AI</a> (it stays in this browser), or <a className="underline" href="/connect">connect your assistant app</a>.
        </CardDescription>
      ) : (
        <>
          <CardDescription>Uses your {providerName(settings)} key, from this browser straight to {providerName(settings)}. It sees a summary of this model, not the drawing.</CardDescription>
          <Textarea
            ref={input}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit()
            }}
            rows={4}
            placeholder="What should I check before sizing these ducts?"
            aria-label="Your question"
          />
          <div className="flex items-center gap-2">
            <Button type="button" disabled={state.kind === 'asking' || !question.trim()} onClick={() => void submit()}>
              {state.kind === 'asking' ? <Spinner /> : null}
              {state.kind === 'asking' ? 'Answering…' : 'Ask'}
            </Button>
            {state.kind === 'asking' ? (
              <Button type="button" variant="outline" onClick={() => abort.current?.abort()}>
                Stop
              </Button>
            ) : null}
            {!question.trim() && state.kind !== 'asking' ? <span className="text-sm text-(--mutiny-muted)">Type a question first.</span> : null}
          </div>
          <div role="status" aria-live="polite" aria-busy={state.kind === 'asking'} className="text-sm">
            {state.kind === 'asking' && !state.text ? <p className="text-(--mutiny-muted)">Waiting for {providerName(settings)}…</p> : null}
            {shown ? <div data-testid="ask-ai-answer" className="rounded-(--mutiny-radius) bg-(--mutiny-subtle) p-2.5 whitespace-pre-wrap">{shown}</div> : null}
            {state.kind === 'answer' && state.stopped ? <p className="mt-1 text-(--mutiny-muted)">Stopped. The answer above is cut short.</p> : null}
            {state.kind === 'error' ? <p className="mt-1 text-(--mutiny-danger)">{state.text}</p> : null}
          </div>
        </>
      )}
    </Card>
  )
}

/** Use the existing session check even when cross-window messaging is unavailable.
 * Unmount the dialog and any pending decisions together on a confirmed sign-out. */
function HostedControls() {
  const [signedOut, setSignedOut] = useState(false)
  const onSignedOut = useCallback(() => setSignedOut(true), [])
  return <>
    <HostedBar signedOut={signedOut} />
    {signedOut
      ? <p role="alert" className="px-3 py-2 text-sm">You are signed out. Log in again and reopen this model.</p>
      : <ApprovalNotices modelId={data.modelId} modelName={data.modelName} onSignedOut={onSignedOut} />}
  </>
}

function HostedBar({ signedOut }: { readonly signedOut: boolean }) {
  const [askOpen, setAskOpen] = useState(false)
  const close = useCallback(() => setAskOpen(false), [])
  return (
    <div className="flex flex-none flex-wrap items-center gap-2 border-b border-(--mutiny-border) bg-(--mutiny-surface) px-3 py-1.5 text-sm text-(--mutiny-text)" data-testid="hosted-bar">
      <Button asChild variant="ghost" size="sm">
        <a href="/models" title="Back to my models">
          ← My models
        </a>
      </Button>
      <img src="/assets/bim-ui/mutiny-icon.svg" alt="" width={20} height={20} />
      <strong className="max-w-[40ch] truncate">{data.modelName}</strong>
      {data.owner ? <span className="text-(--mutiny-muted)">{data.owner}'s</span> : null}
      {data.access === 'view' ? (
        <Badge variant="secondary" title="The owner shared this model to view. Edits are refused.">View only</Badge>
      ) : null}
      <span className="ml-auto flex flex-wrap items-center gap-2">
        <ThemeToggle />
        {data.reviewsEnabled && !signedOut ? <Reviews router={host.router} modelId={data.modelId} modelName={data.modelName} userId={data.userId} onOpen={close} /> : null}
        <Button type="button" variant={askOpen ? 'outline' : 'default'} size="sm" onClick={() => setAskOpen((v) => !v)} aria-expanded={askOpen}>
          Ask AI
        </Button>
        <Button asChild variant="ghost" size="sm">
          <a href="/connect">Connect an assistant</a>
        </Button>
        <Button asChild variant="ghost" size="sm">
          <a href={`/models/${encodeURIComponent(data.modelId)}/copy-access`}>Private copies</a>
        </Button>
        {data.quoteLabel ? (
          <Button asChild variant="outline" size="sm">
            <a href={`/quote?model=${encodeURIComponent(data.modelId)}`}>{data.quoteLabel}</a>
          </Button>
        ) : null}
      </span>
      {askOpen ? createPortal(<AskAiPanel onClose={close} />, document.body) : null}
    </div>
  )
}

/** Menus, selects and dialogs mount inside the Mutiny root so they wear its palette. */
function Overlays({ children }: { children: ReactNode }) {
  const root = useMutinyPortalContainer()
  return <PortalContainerProvider container={root}>{children}</PortalContainerProvider>
}

const mount = document.getElementById('app')
if (!mount) throw new Error('[mutinybim-web] the page has no #app element')

createRoot(mount).render(
  <StrictMode>
    <MutinyThemeProvider presentation="standalone" theme={THEME} hostVars={mutinyToShadcnVars} colorSchemeAdapter={schemeAdapter} initialColorScheme={data.colorScheme} applyToDocument className="flex h-dvh min-h-0 w-full flex-col overflow-hidden bg-(--mutiny-surface)" data-testid="mutiny-root">
      <TooltipProvider>
        <Overlays>
          <HostedControls />
          <EditorHostProvider host={host}>
            <BuildingModelSurface projectId={data.modelId} projectName={data.modelName} projectNumber="" userId={data.userId} userName={data.displayName} initialView={initialView} />
          </EditorHostProvider>
        </Overlays>
      </TooltipProvider>
      <Toaster />
    </MutinyThemeProvider>
  </StrictMode>,
)
