// SPDX-License-Identifier: Apache-2.0
/** Check file framing only. Never run a parser, resolve an xref or convert an original during upload. */
export function cadOriginal(name: string, bytes: Buffer): boolean {
  if (/\.dwg$/i.test(name))
    return bytes.length >= 64 && /^AC10(?:09|12|14|15|18|21|24|27|32)$/.test(bytes.subarray(0, 6).toString("latin1"));
  if (!/\.dxf$/i.test(name)) return false;
  if (bytes.subarray(0, 22).equals(Buffer.from("AutoCAD Binary DXF\r\n\x1a\0")))
    return bytes.subarray(-5).equals(Buffer.from("\0EOF\0"));
  const start = bytes.subarray(0, 4096).toString("utf8").replace(/^\uFEFF/, "");
  const end = bytes.subarray(-1024).toString("latin1");
  return /^(?:[ \t]*999[ \t]*\r?\n[^\r\n]*\r?\n)*[ \t]*0[ \t]*\r?\n[ \t]*SECTION[ \t]*\r?\n/i.test(start)
    && /\n[ \t]*0[ \t]*\r?\n[ \t]*EOF\s*$/i.test(end);
}
