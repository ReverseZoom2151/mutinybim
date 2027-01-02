/** @jest-environment node */
import { markViewOnlyRequests, viewOnlyAddress } from '../demo/view-only-requests'

const page = 'http://127.0.0.1:3751/m/showcase-demo?view=plan&access=view'

it('marks requests to the page\'s own server with access=view and leaves other sites alone', () => {
  expect(viewOnlyAddress('/api/local/linked-models/list?projectId=showcase-demo', page)).toBe('http://127.0.0.1:3751/api/local/linked-models/list?projectId=showcase-demo&access=view')
  expect(viewOnlyAddress(new URL('http://127.0.0.1:3751/api/dev/proposals'), page)).toBe('http://127.0.0.1:3751/api/dev/proposals?access=view')
  expect(viewOnlyAddress('/api/dev/proposals?access=edit', page)).toBe('http://127.0.0.1:3751/api/dev/proposals?access=view')
  expect(viewOnlyAddress('https://tiles.example.org/1.png', page)).toBe('https://tiles.example.org/1.png')
})

it('marks every fetch and XMLHttpRequest a view-only page sends', async () => {
  const fetched: string[] = []
  const opened: string[] = []
  class FakeXhr { open(method: string, address: string | URL) { opened.push(`${method} ${String(address)}`) } }
  const win = {
    location: { href: page },
    fetch: async (input: RequestInfo | URL) => { fetched.push(input instanceof Request ? input.url : String(input)); return new Response('{}') },
    XMLHttpRequest: FakeXhr,
  } as unknown as Pick<typeof globalThis, 'fetch' | 'location' | 'XMLHttpRequest'>
  markViewOnlyRequests(win)
  await win.fetch('/api/dev/proposals', { method: 'POST', body: '{}' })
  await win.fetch(new Request('http://127.0.0.1:3751/api/local/drawing-sets/issue', { method: 'POST', body: '{}' }))
  await win.fetch('https://tiles.example.org/1.png')
  new win.XMLHttpRequest().open('PUT', '/api/local/linked-models/upload/0b0e1c9e-4a8e-4f61-9f0a-2d7c5f1e3b11')
  expect(fetched).toEqual([
    'http://127.0.0.1:3751/api/dev/proposals?access=view',
    'http://127.0.0.1:3751/api/local/drawing-sets/issue?access=view',
    'https://tiles.example.org/1.png',
  ])
  expect(opened).toEqual(['PUT http://127.0.0.1:3751/api/local/linked-models/upload/0b0e1c9e-4a8e-4f61-9f0a-2d7c5f1e3b11?access=view'])
})

it('preserves buffered POST bytes and fetch overrides and forwards external Requests untouched', async () => {
  const seen: Request[] = []
  class FakeXhr { open() {} }
  const win = {
    location: { href: page },
    fetch: async (input: Request) => { seen.push(input); return new Response('{}') },
    XMLHttpRequest: FakeXhr,
  } as unknown as Pick<typeof globalThis, 'fetch' | 'location' | 'XMLHttpRequest'>
  markViewOnlyRequests(win)
  const target = new URL('/api/local/drawing-sets/status', page)
  const bytes = new Uint8Array([0, 1, 255, 10])
  const options = { method: 'POST', body: bytes, headers: { 'Content-Type': 'text/plain' } }
  const keep = new Request(target, { ...options, keepalive: true })
  const opaque = new Request(target, { ...options, mode: 'no-cors' })
  const external = new Request('https://tiles.example.org/preview', { ...options, keepalive: true })
  await win.fetch(keep)
  await win.fetch(opaque)
  await win.fetch(new Request(target, options))
  await win.fetch(new Request(target, options), { body: 'changed', keepalive: true })
  await win.fetch(external)
  expect(seen).toHaveLength(5)
  for (const request of seen.slice(0, 3)) {
    expect(request.url).toBe(target.href + '?access=view')
    expect(request.headers.get('content-type')).toBe('text/plain')
    expect(new Uint8Array(await request.arrayBuffer())).toEqual(bytes)
  }
  expect(seen[0]?.keepalive).toBe(true)
  expect(seen[1]?.mode).toBe('no-cors')
  expect(await seen[3]?.text()).toBe('changed')
  expect(seen[3]?.keepalive).toBe(true)
  expect(seen[4]).toBe(external)
  expect(external.bodyUsed).toBe(false)
})
