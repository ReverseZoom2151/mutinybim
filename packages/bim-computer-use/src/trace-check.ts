// SPDX-License-Identifier: Apache-2.0
//
// Reading a trace back through its digests (#3503). Replay and MutinyBench read here. A trace on disk is outside data:
// its size is checked before anything is read, every value under a digest key must be a sha384 digest, and every
// stored file a line names is read and checked against its name. One changed file refuses the whole trace, and
// nothing is ever rewritten.

import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { keyWords } from "./redact";
import { refuse, type Refusal } from "./refusal";
import { BLOB_DIR, DEFAULT_BUDGET, readBlob, readTrace, TRACE_FILE, type BlobKind, type ReadTrace } from "./trace";

// Re-exported here so the package index needs one line for this piece.
export { redactError } from "./redact";
export { canonicalJson } from "./trace";

export interface CheckedTrace extends ReadTrace {
  readonly ok: true;
  /** Distinct sha384 digests the lines name. */
  readonly digests: number;
  /** Of those, the ones with a stored file that was read and still matched its name. */
  readonly verified: number;
  /** Named by a line but with no stored file: screenshots without opt-in, or a policy digest. */
  readonly digestOnly: number;
  /** Values under a digest key that are not a sha384 digest. */
  readonly badDigests: number;
  /** Files in the blob folder that no line names, or whose name is not a digest. */
  readonly strayFiles: number;
}

const DIGEST = /^[0-9a-f]{96}$/;
const BLOB_NAME = /^([0-9a-f]{96})\.(png|json)$/;
const isDigestKey = (key: string): boolean => keyWords(key).some((word) => word === "sha384" || word === "digest");

function collectDigests(key: string | null, value: unknown, depth: number, found: Set<string>, bad: { count: number }): void {
  if (depth > 8) return;
  if (key !== null && isDigestKey(key) && (value === null || typeof value !== "object")) {
    if (typeof value === "string" && DIGEST.test(value)) found.add(value);
    else if (value !== null && value !== undefined) bad.count += 1;
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectDigests(key, item, depth + 1, found, bad);
  } else if (value && typeof value === "object") {
    for (const [childKey, child] of Object.entries(value)) collectDigests(childKey, child, depth + 1, found, bad);
  }
}

export interface CheckTraceOptions {
  /** The most bytes of trace and stored files to read. Defaults to the writer's own budget. */
  readonly maxBytes?: number;
}

/**
 * Reads a trace folder and checks it through its digests. Refused when the trace is missing, larger than a session
 * may write, or when any stored file no longer matches its digest.
 */
export function checkTrace(dir: string, options: CheckTraceOptions = {}): CheckedTrace | Refusal {
  const maxBytes = options.maxBytes ?? DEFAULT_BUDGET.maxBytes;
  let total: number;
  let names: string[];
  try {
    total = statSync(path.join(dir, TRACE_FILE)).size;
  } catch {
    return refuse("blob_missing", "the trace file is missing");
  }
  try {
    names = readdirSync(path.join(dir, BLOB_DIR));
  } catch {
    names = [];
  }
  const stored = new Map<string, BlobKind[]>();
  let strayFiles = 0;
  for (const name of names) {
    const match = BLOB_NAME.exec(name);
    if (!match?.[1] || !match[2]) {
      strayFiles += 1;
      continue;
    }
    try {
      total += statSync(path.join(dir, BLOB_DIR, name)).size;
    } catch {
      return refuse("blob_missing", "a stored file could not be read");
    }
    stored.set(match[1], [...(stored.get(match[1]) ?? []), match[2] as BlobKind]);
  }
  if (total > maxBytes) return refuse("budget_exceeded", "the trace is larger than a session may write");

  const trace = readTrace(dir);
  const named = new Set<string>();
  const bad = { count: 0 };
  for (const line of trace.lines) collectDigests(null, line, 0, named, bad);

  let verified = 0;
  for (const digest of named) {
    const kinds = stored.get(digest);
    if (!kinds) continue;
    for (const kind of kinds) {
      const read = readBlob(dir, digest, kind);
      if (!read.ok) return read;
    }
    verified += 1;
  }
  for (const digest of stored.keys()) if (!named.has(digest)) strayFiles += stored.get(digest)?.length ?? 0;

  return {
    ok: true,
    ...trace,
    digests: named.size,
    verified,
    digestOnly: named.size - verified,
    badDigests: bad.count,
    strayFiles,
  };
}
