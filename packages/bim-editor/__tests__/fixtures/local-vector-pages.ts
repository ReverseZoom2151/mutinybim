/** Small authored PDF with no downloaded plan bytes. Valid cross references and exact ASCII stream lengths. */
export function localVectorPagesPdf(): Uint8Array<ArrayBuffer> {
  const pages = [
    { content: 'q 2 w 0 G 20 30 m 60 50 l S Q' },
    { content: 'BT /F1 8 Tf 20 30 Td (A) Tj ET' },
    { content: 'q 20 0 0 15 10 10 cm /Raster Do Q' },
    { content: 'q 1 0 0 1 2 3 cm 20 30 m 60 50 l S Q' },
    { content: '20 30 m 60 50 l S 10 20 m 80 40 l S' },
    { content: '20 30 m 40 30 l 40 50 l h f' },
    { content: '0 0 40 40 re W n 20 30 m 60 50 l S' },
    { content: '20 30 m 60 50 l S', page: '/Rotate 90' },
    { content: 'q Q' },
    { content: '20 30 m 60 50 l S', page: '/CropBox [10 10 110 90]' },
    { content: '[2 2] 0 d 20 30 m 60 50 l S' },
    { content: 'BT /F3 24 Tf 20 30 Td (A) Tj ET' },
    { content: 'q 1 w 0 G 20 20 m 60 20 l 60 60 l 100 80 l S Q' },
    { content: '10 10 m 80 80 l 80 10 l 10 80 l S' },
    { content: '20 30 m 60 30 l 40 30 l S' },
  ]
  const n = 3 + pages.length * 2
  const resources = `/Resources << /Font << /F1 ${n} 0 R /F3 ${n + 2} 0 R >> /XObject << /Raster ${n + 1} 0 R >> >>`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + 2 * i} 0 R`).join(' ')}] >>`,
  ]
  function stream(content: string, extra = '') {
    return `<< /Length ${content.length} ${extra} >>\nstream\n${content}\nendstream`
  }
  for (const { content, page = '' } of pages) {
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 100] ${resources} ${page} /Contents ${objects.length + 2} 0 R >>`)
    objects.push(stream(content))
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  objects.push(stream('7F>', '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /ASCIIHexDecode'))
  objects.push(`<< /Type /Font /Subtype /Type3 /FontBBox [0 0 1000 1000] /FontMatrix [0.001 0 0 0.001 0 0]
 /CharProcs << /mark ${n + 3} 0 R >> /Encoding << /Type /Encoding /Differences [65 /mark] >> /FirstChar 65 /LastChar 65 /Widths [1000] /Resources << >> >>`)
  // Even a glyph whose actual CharProc paints a single line must not become a trace.
  objects.push(stream('1000 0 d0 100 100 m 900 900 l S'))
  let bytes = '%PDF-1.4\n'
  const offsets: number[] = []
  for (const [i, body] of objects.entries()) {
    offsets.push(bytes.length)
    bytes += `${i + 1} 0 obj\n${body}\nendobj\n`
  }
  const xref = bytes.length
  bytes += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) bytes += `${String(offset).padStart(10, '0')} 00000 n \n`
  bytes += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(bytes)
}
