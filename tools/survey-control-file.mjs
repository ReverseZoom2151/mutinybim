#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";

const maxBytes = 48_000;
async function boundedFile(path, limit) {
  const file = await open(path, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw new Error("Open a regular file within the supported size.");
    const bytes = Buffer.alloc(limit + 1);
    let read = 0;
    while (read < bytes.length) {
      const { bytesRead } = await file.read(bytes, read, bytes.length - read, read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    if (read !== stat.size) throw new Error("The file length changed while opening it.");
    return bytes.subarray(0, read);
  } finally { await file.close(); }
}
const pin = (bytes) => ({ format: "mutiny-survey-csv/v1", byteCount: bytes.length, digest: "sha256:" + createHash("sha256").update(bytes).digest("hex") });
const [action, source, retained, ...extra] = process.argv.slice(2);
try {
  if (!source || extra.length || (action === "pin" ? retained !== undefined : action !== "verify" || !retained)) {
    throw new Error("Run survey-control-file.mjs pin <source.csv> or verify <source.csv> <retained-bundle.json>.");
  }
  const bytes = await boundedFile(source, maxBytes);
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const file = pin(bytes), hex = bytes.toString("hex");
  if (action === "pin") console.log(JSON.stringify({ file, hex }));
  else {
    const previous = JSON.parse((await boundedFile(retained, maxBytes * 2 + 1024)).toString("utf8"));
    if (previous?.file?.format !== file.format || previous.file.byteCount !== file.byteCount || previous.file.digest !== file.digest || previous.hex !== hex) {
      throw new Error("The source bytes do not match the retained survey bundle.");
    }
    console.log(JSON.stringify({ status: "verified", file }));
  }
} catch (error) {
  console.error(error?.code ? "Could not read the selected local survey or attachment file." : error instanceof Error ? error.message : "Could not verify the survey file.");
  process.exitCode = 1;
}
