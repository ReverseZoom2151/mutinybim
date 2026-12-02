/** A local original, not an uploaded file or a rendered page preview. */
export interface LocalPdfPin {
  readonly ref: string
  readonly name: string
  readonly page: number
  readonly digest: string
}

export type LocalPdfNotRead = { readonly coverage: 'not-read'; readonly reason: string }
export type LocalPdfTask<Page> = {
  destroy(): Promise<void>
  readonly promise: Promise<{ readonly numPages: number; getPage(page: number): Promise<Page> }>
}

const MAX_FILE_BYTES = 16 * 1024 * 1024
const READ_TIMEOUT_MS = 15_000
const ORIGINAL_DIGEST = /^sha256:[a-f0-9]{64}$/

export function hasOriginalPdfPin(pin: LocalPdfPin): boolean {
  return ORIGINAL_DIGEST.test(pin.digest) && Number.isInteger(pin.page) && pin.page > 0
}

export async function openBrowserLocalPdf(bytes: Uint8Array<ArrayBuffer>) {
  const { PDF_WORKER_SRC, PDF_DOCUMENT_OPTIONS } = await import('@permitzip/bim-editor/assets/pdf-worker')
  const { pdfjs } = await import('react-pdf')
  pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC
  // Only existing app worker/font assets, no document URL or remote extraction.
  return { pdfjs, task: pdfjs.getDocument({
    data: bytes, ...PDF_DOCUMENT_OPTIONS, disableFontFace: true, useSystemFonts: false, stopAtErrors: true, enableXfa: false,
  }) }
}

export function localPdfNotRead(reason: string): LocalPdfNotRead { return { coverage: 'not-read', reason } }

/** Verify local bytes before opening exactly the saved page, with a deadline and worker cleanup. */
export async function inspectVerifiedLocalPdf<Page, Result>(
  file: Pick<File, 'size' | 'arrayBuffer'>, pin: LocalPdfPin, signal: AbortSignal,
  open: (bytes: Uint8Array<ArrayBuffer>) => Promise<LocalPdfTask<Page>>,
  inspect: (page: Page, active: AbortSignal) => Promise<Result>,
): Promise<Result | LocalPdfNotRead> {
  if (!hasOriginalPdfPin(pin)) return localPdfNotRead('This page has no pinned original PDF hash. A picture cannot verify the original page.')
  if (!Number.isInteger(file.size) || file.size < 1 || file.size > MAX_FILE_BYTES) return localPdfNotRead('Choose a local PDF no larger than 16 MiB.')
  const deadline = AbortSignal.timeout(READ_TIMEOUT_MS)
  const active = AbortSignal.any([signal, deadline])
  let task: LocalPdfTask<Page> | undefined
  let destroying: Promise<void> | undefined
  const stop = () => {
    if (task) destroying ??= task.destroy().catch(() => undefined)
    return destroying
  }
  const abort = () => { void stop() }
  try {
    active.throwIfAborted()
    const bytes = await file.arrayBuffer()
    active.throwIfAborted()
    if (bytes.byteLength !== file.size || !globalThis.crypto?.subtle) return localPdfNotRead('The selected PDF bytes could not be verified in this browser.')
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    active.throwIfAborted()
    const digest = 'sha256:' + Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
    if (digest !== pin.digest) return localPdfNotRead('The selected PDF is not the pinned source revision.')
    task = await open(new Uint8Array(bytes))
    active.addEventListener('abort', abort, { once: true })
    if (active.aborted) abort()
    const doc = await task.promise
    active.throwIfAborted()
    if (pin.page > doc.numPages) return localPdfNotRead('The PDF does not contain the pinned page number.')
    const page = await doc.getPage(pin.page)
    active.throwIfAborted()
    return await inspect(page, active)
  } catch (error) {
    signal.throwIfAborted()
    if (deadline.aborted) return localPdfNotRead('The PDF took too long to read. The page was not checked.')
    if (error instanceof Error && error.name === 'PasswordException') return localPdfNotRead('This PDF requires a password. The page was not checked.')
    return localPdfNotRead('The selected PDF page could not be read.')
  } finally {
    active.removeEventListener('abort', abort)
    await stop()
  }
}
