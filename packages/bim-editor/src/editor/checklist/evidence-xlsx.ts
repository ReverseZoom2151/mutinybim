// SPDX-License-Identifier: Apache-2.0
import { documentEvidenceCell, documentEvidenceRange } from '@permitzip/bim-kernel'

const decoder = new TextDecoder('utf-8', { fatal: true })
const PART_LIMIT = 4 * 1024 * 1024
const SHEET_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PACKAGE_REL = 'http://schemas.openxmlformats.org/package/2006/relationships'

export interface OpenEvidenceCell { readonly address: string; readonly text: string; readonly storedFormulaResult?: boolean }

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  return value >>> 0
})

/** Bounded ZIP/CRC read adapted from styled workbook intake. Only the exact worksheet's named XML parts are opened. */
function workbookParts(bytes: Uint8Array) {
  if (bytes.length < 22 || bytes.length > 16 * 1024 * 1024) throw Error('Choose a supported workbook up to 16 MB.')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const word = (at: number) => view.getUint16(at, true)
  const long = (at: number) => view.getUint32(at, true)
  const first = Math.max(0, bytes.length - 65557)
  let end = bytes.length - 22
  for (; end >= first; end--) if (long(end) === 0x06054b50 && end + 22 + word(end + 20) === bytes.length) break
  if (end < first) throw Error('This is not a complete XLSX archive.')
  const count = word(end + 10), start = long(end + 16)
  if (!count || count > 256 || word(end + 4) || word(end + 6) || word(end + 8) !== count || start + long(end + 12) !== end) {
    throw Error('This XLSX directory is unsupported.')
  }
  const entries = new Map<string, { offset: number; flags: number; method: number; size: number; packed: number; crc: number }>()
  let at = start
  for (let i = 0; i < count; i++) {
    if (at > end - 46 || long(at) !== 0x02014b50 || word(at + 34)) throw Error('This XLSX directory is unreadable.')
    const nameEnd = at + 46 + word(at + 28), next = nameEnd + word(at + 30) + word(at + 32)
    if (nameEnd === at + 46 || next > end) throw Error('This XLSX part list is unreadable.')
    const name = decoder.decode(bytes.subarray(at + 46, nameEnd))
    if (entries.has(name) || /[\\:\u0000-\u001f]/u.test(name) || name.startsWith('/') || name.split('/').some(p => p === '.' || p === '..')) {
      throw Error('This XLSX part list is ambiguous.')
    }
    entries.set(name, { offset: long(at + 42), flags: word(at + 8), method: word(at + 10), size: long(at + 24), packed: long(at + 20), crc: long(at + 16) })
    at = next
  }
  if (at !== end) throw Error('This XLSX directory has trailing records.')

  return async (name: string) => {
    const entry = entries.get(name)
    if (!entry || entry.size > PART_LIMIT || entry.packed > PART_LIMIT || entry.flags & (1 | 32 | 64 | 8192) ||
        (entry.method !== 0 && entry.method !== 8)) throw Error('A selected workbook part cannot be read within the preview limits.')
    const n = entry.offset
    if (n > start - 30 || long(n) !== 0x04034b50 || word(n + 6) !== entry.flags || word(n + 8) !== entry.method) {
      throw Error('A workbook part does not match the archive directory.')
    }
    const nameEnd = n + 30 + word(n + 26), data = nameEnd + word(n + 28)
    if (data + entry.packed > start || decoder.decode(bytes.subarray(n + 30, nameEnd)) !== name) throw Error('A workbook part is incomplete.')
    const packed = bytes.subarray(data, data + entry.packed)
    let expanded = packed
    if (entry.method === 8) {
      const read = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start(controller) { controller.enqueue(new Uint8Array(packed)); controller.close() },
      }).pipeThrough(new DecompressionStream('deflate-raw')).getReader()
      try {
        expanded = new Uint8Array(entry.size)
        let length = 0
        for (;;) {
          const item = await read.read()
          if (item.done) break
          if (length + item.value.length > entry.size) throw Error('A workbook part exceeds the declared size.')
          expanded.set(item.value, length)
          length += item.value.length
        }
        if (length !== entry.size) throw Error('A workbook part ended early.')
      } finally { await read.cancel().catch(() => undefined) }
    }
    let crc = 0xffffffff
    for (const byte of expanded) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!
    if (expanded.length !== entry.size || ((crc ^ 0xffffffff) >>> 0) !== entry.crc) throw Error('A workbook part does not match its stored checksum.')
    return decoder.decode(expanded)
  }
}

function xml(source: string, root: string, ns: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw Error('Workbook declarations are not supported.')
  const doc = new DOMParser().parseFromString(source, 'application/xml')
  if (doc.documentElement.localName !== root || doc.documentElement.namespaceURI !== ns || doc.getElementsByTagName('parsererror').length) {
    throw Error('The selected workbook XML could not be read.')
  }
  return doc.documentElement
}

const children = (el: Element | undefined, name: string) => el ? Array.from(el.children).filter(e => e.localName === name && e.namespaceURI === el.namespaceURI) : []
const child = (el: Element | undefined, name: string) => children(el, name)[0]
const text = (el: Element | undefined) => el?.textContent ?? ''
const richText = (el: Element | undefined) => text(child(el, 't')) + children(el, 'r').map(run => text(child(run, 't'))).join('')

export function evidenceAddresses(range: string) {
  const box = documentEvidenceRange(range)
  if (!box || (box.end.row - box.start.row + 1) * (box.end.column - box.start.column + 1) > 400) {
    throw Error('Choose a worksheet rectangle of no more than 400 cells.')
  }
  return box
}

export function evidenceAddress(row: number, column: number) {
  let prefix = ''
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) prefix = String.fromCharCode(65 + (n - 1) % 26) + prefix
  return prefix + row
}

export async function readEvidenceWorkbook(bytes: Uint8Array, name: string, range: string) {
  const box = evidenceAddresses(range), part = workbookParts(bytes)
  const book = xml(await part('xl/workbook.xml'), 'workbook', SHEET_NS)
  const sheets = children(child(book, 'sheets'), 'sheet').filter(s => s.getAttribute('name') === name)
  if (sheets.length !== 1 || ![null, 'visible'].includes(sheets[0]!.getAttribute('state'))) {
    throw Error('The exact file does not contain one visible worksheet with that name.')
  }
  const id = sheets[0]!.getAttributeNS(REL, 'id')
  const links = children(xml(await part('xl/_rels/workbook.xml.rels'), 'Relationships', PACKAGE_REL), 'Relationship')
  const found = links.filter(r => r.getAttribute('Id') === id && r.getAttribute('Type') === `${REL}/worksheet`)
  const target = found[0]?.getAttribute('Target')?.match(/^(?:\/xl\/)?(worksheets\/sheet\d+\.xml)$/)?.[1]
  if (found.length !== 1 || !target || found[0]?.getAttribute('TargetMode') === 'External') throw Error('The worksheet does not have one supported internal part.')
  const sheet = xml(await part(`xl/${target}`), 'worksheet', SHEET_NS)
  const cells = new Map<string, Element>()
  let rows = 0, columns = 0, count = 0
  for (const row of children(child(sheet, 'sheetData'), 'row')) for (const c of children(row, 'c')) {
    if (++count > 20_000) throw Error('The worksheet exceeds the local preview limit.')
    const key = c.getAttribute('r') ?? '', at = documentEvidenceCell(key)
    if (!at || !/^[A-Z]{1,3}[1-9]\d*$/.test(key)) throw Error('A worksheet cell address is unreadable.')
    rows = Math.max(rows, at.row)
    columns = Math.max(columns, at.column)
    if (at.row < box.start.row || at.row > box.end.row || at.column < box.start.column || at.column > box.end.column) continue
    if (cells.has(key)) throw Error('A selected cell is repeated in the workbook.')
    cells.set(key, c)
  }
  let shared: readonly Element[] | undefined
  const selected: OpenEvidenceCell[] = []
  for (let row = box.start.row; row <= box.end.row; row++) for (let col = box.start.column; col <= box.end.column; col++) {
    const address = evidenceAddress(row, col), cell = cells.get(address), type = cell?.getAttribute('t')
    const formula = Boolean(child(cell, 'f')), stored = child(cell, 'v')
    if (formula && !stored) throw Error('A selected formula has no readable stored result.')
    let value = text(stored)
    if (type === 'inlineStr') value = richText(child(cell, 'is'))
    else if (type === 's') {
      const link = links.filter(r => r.getAttribute('Type') === `${REL}/sharedStrings`)
      const name = link[0]?.getAttribute('Target')
      if (link.length !== 1 || ![null, 'Internal'].includes(link[0]!.getAttribute('TargetMode')) ||
          !['sharedStrings.xml', '/xl/sharedStrings.xml'].includes(name ?? '')) throw Error('The workbook shared-string link is unreadable.')
      shared ??= children(xml(await part('xl/sharedStrings.xml'), 'sst', SHEET_NS), 'si')
      const item = /^\d{1,7}$/.test(value) ? shared[Number(value)] : undefined
      if (!item) throw Error('A selected shared string cannot be read.')
      value = richText(item)
    } else if (type && !['n', 'str', 'b', 'd'].includes(type)) throw Error('A selected cell has an unsupported value type.')
    if (value.length > 2000) throw Error('A selected cell exceeds the preview text limit.')
    selected.push({ address, text: value, ...(formula ? { storedFormulaResult: true } : {}) })
  }
  return { rows, columns, selected }
}
