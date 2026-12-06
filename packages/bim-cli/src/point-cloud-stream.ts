// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";

export const MiB = 1024 * 1024;
export const maxBytes = 250_000_000;
export const maxPoints = 10_000_000;
export type Vec = [number, number, number];
export const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Hash each original chunk exactly once. Only one bounded read is retained across chunk boundaries. */
export function pointCloudCursor(input: AsyncIterator<Uint8Array>) {
  const hash = createHash("sha512");
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let chunk: Uint8Array = new Uint8Array(), index = 0, consumed = 0, loaded = 0, done = false;
  async function next() {
    const result = await input.next();
    if (result.done) { done = true; return; }
    chunk = result.value;
    index = 0;
    if (!chunk.byteLength || chunk.byteLength > MiB) throw new Error("Read the survey source in nonempty chunks of at most 1 MiB.");
    loaded += chunk.byteLength;
    if (loaded > maxBytes) throw new Error("The survey source exceeds this inspection's 250 MB byte limit.");
    hash.update(chunk);
  }
  async function hasRemaining() {
    if (index >= chunk.byteLength && !done) await next();
    return !done && index < chunk.byteLength;
  }
  async function take(size: number) {
    if (!Number.isSafeInteger(size) || size < 0 || size > MiB) throw new Error("A survey read is out of bounds.");
    if (size === 0) return new Uint8Array();
    if (index >= chunk.byteLength && !done) await next();
    if (!done && index + size <= chunk.byteLength) {
      const read = chunk.subarray(index, index + size);
      index += size;
      consumed += size;
      return read;
    }
    const data = new Uint8Array(size);
    for (let at = 0; at < size;) {
      if (index >= chunk.byteLength && !done) await next();
      if (done) throw new Error("The survey source ends before its declared header, records or points.");
      const count = Math.min(size - at, chunk.byteLength - index);
      data.set(chunk.subarray(index, index + count), at);
      index += count;
      at += count;
      consumed += count;
    }
    return data;
  }
  async function skip(count: number) {
    if (!Number.isSafeInteger(count) || count < 0 || consumed + count > maxBytes) throw new Error("A declared survey offset is out of bounds.");
    while (count > 0) {
      const size = Math.min(count, MiB);
      await take(size);
      count -= size;
    }
  }
  async function line(): Promise<string | null> {
    let prefix: Uint8Array | undefined;
    let size = 0;
    while (index < chunk.byteLength || await hasRemaining()) {
      const nl = chunk.indexOf(10, index), end = nl === -1 ? chunk.byteLength : nl;
      const part = chunk.subarray(index, end);
      if (size + part.length > 4096) throw new Error("A survey line exceeds 4096 bytes.");
      index = end + (nl === -1 ? 0 : 1);
      consumed += part.length + (nl === -1 ? 0 : 1);
      if (!prefix && nl !== -1) return text.decode(part).replace(/\r$/u, "");
      prefix ??= new Uint8Array(4096);
      prefix.set(part, size);
      size += part.length;
      if (nl !== -1) break;
    }
    return prefix ? text.decode(prefix.subarray(0, size)).replace(/\r$/u, "") : null;
  }
  return { take, skip, line, hasRemaining, position: () => consumed, async finish() {
    while (!done) await next();
    return { byteLength: loaded, digest: `sha512:${hash.digest("hex")}` };
  } };
}
