// SPDX-License-Identifier: Apache-2.0
//
// The trace (#3449, #3503): one JSONL line per step in a private folder outside the source tree, close in spirit to
// MutinyBench's trace.jsonl. Every record is redacted before it is written. Screenshots and accessibility trees are
// stored once, as files named by their sha384 digest, and lines hold only the digests. A session stops recording at
// a size budget and says so. A reader checks each file's digest, skips a torn last line, counts bad lines and never
// replaces a damaged trace.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { saidYes } from "./evidence";
import { isLoopbackHostname } from "./guards";
import { createPrivateFolder } from "./private-folder";
import { redactTraceRecord } from "./redact";
import { refuse, type Refusal } from "./refusal";

export const TRACE_VERSION = 1;
export const TRACE_FILE = "trace.jsonl";
export const BLOB_DIR = "blobs";

export interface TraceBudget {
  /** Bytes for lines and stored files together. */
  readonly maxBytes: number;
  readonly maxEvents: number;
  readonly maxFiles: number;
  readonly maxLineBytes: number;
}

export const DEFAULT_BUDGET: TraceBudget = { maxBytes: 64 * 1024 * 1024, maxEvents: 2_000, maxFiles: 400, maxLineBytes: 8 * 1024 };

/** The envelope of one trace line, checked once when a trace is read back. Newer fields pass through. */
export interface TraceLine {
  v: number;
  seq: number;
  t: number;
  kind: string;
  [field: string]: unknown;
}
export const traceLine: z.ZodType<TraceLine> = z.looseObject({
  v: z.number().int(),
  seq: z.number().int().nonnegative(),
  t: z.number().nonnegative(),
  kind: z.string(),
});

export type BlobKind = "png" | "json";

export const sha384 = (bytes: Uint8Array | string): string => createHash("sha384").update(bytes).digest("hex");

export interface StoredBlob {
  readonly sha384: string;
  readonly bytes: number;
  /** Relative to the trace folder; absent when the file was not kept (screenshots without opt-in). */
  readonly file?: string;
}

export interface TraceWriterOptions {
  /**
   * Keep screenshot and accessibility-tree files. Without it the trace keeps their digests only. Both can hold what
   * was on screen and are never redacted, so keeping them is a per-session choice.
   */
  readonly keepCaptures: boolean;
  readonly budget?: Partial<TraceBudget>;
  /** Where the private session folder is made. Defaults to the system temp folder. */
  readonly parent?: string;
  readonly now?: () => number;
  /**
   * Test only: leave text fields readable for a fixture run. Refused outside a test run and for any page that is not
   * on loopback, so no session the agent drives can turn redaction off.
   */
  readonly fixtureText?: { readonly pageUrl: string };
}

/** Refuses the fixture switch unless this is a test run against a loopback page. */
function checkFixtureText(fixture: { readonly pageUrl: string }): Refusal | null {
  if (process.env.NODE_ENV !== "test") return refuse("bad_policy", "text redaction can only be turned off in a test run");
  let url: URL;
  try {
    url = new URL(fixture.pageUrl);
  } catch {
    return refuse("bad_url", "the fixture page is not a URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return refuse("scheme_not_allowed", "the fixture page must be served over http");
  if (url.username || url.password) return refuse("credentials_in_url", "the fixture page URL carries credentials");
  if (!isLoopbackHostname(url.hostname)) return refuse("host_not_loopback", "text redaction can only be turned off for a loopback fixture page");
  return null;
}

/** JSON with object keys sorted, so the same tree always gives the same bytes and the same digest. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  });
}

export class TraceWriter {
  private seq = 0;
  private bytes = 0;
  private files = 0;
  private stopped: Refusal | null = null;
  private readonly started: number;
  private readonly budget: TraceBudget;
  private readonly now: () => number;

  private constructor(readonly dir: string, private readonly options: TraceWriterOptions) {
    this.budget = { ...DEFAULT_BUDGET, ...options.budget };
    this.now = options.now ?? Date.now;
    this.started = this.now();
    mkdirSync(path.join(dir, BLOB_DIR));
    // The session start says what this trace keeps, and that kept captures are never redacted.
    this.record({
      kind: "start",
      redaction: options.fixtureText ? "off_for_fixture" : "on",
      keepCaptures: options.keepCaptures,
      capturesRedacted: false,
      budget: { ...this.budget },
    });
  }

  /** Makes a private session folder. A folder that cannot be shown to be private is removed and refused. */
  static open(options: TraceWriterOptions): TraceWriter | Refusal {
    const fixture = options.fixtureText ? checkFixtureText(options.fixtureText) : null;
    if (fixture) return fixture;
    const folder = createPrivateFolder("mutiny-cu-", options.parent);
    if (!saidYes(folder.private)) {
      rmSync(folder.dir, { recursive: true, force: true });
      return refuse("folder_not_private", folder.private.state === "unknown" ? `the trace folder could not be shown to be private (${folder.private.reason})` : "the trace folder is readable by others");
    }
    return new TraceWriter(folder.dir, options);
  }

  get isStopped(): boolean {
    return this.stopped !== null;
  }

  get usage(): { bytes: number; events: number; files: number } {
    return { bytes: this.bytes, events: this.seq, files: this.files };
  }

  /** Writes one redacted record. Returns a refusal once the budget is spent. */
  record(record: Readonly<Record<string, unknown>> & { kind: string }): Refusal | null {
    if (this.stopped) return this.stopped;
    // One line is kept back so the "stopped" line always fits.
    if (this.seq + 1 >= this.budget.maxEvents) return this.stop("event count");
    const full = redactTraceRecord({ ...record, v: TRACE_VERSION, seq: this.seq, t: this.now() - this.started }, { text: this.options.fixtureText ? "fixture" : "redact" });
    let line = `${JSON.stringify(full)}\n`;
    if (Buffer.byteLength(line) > this.budget.maxLineBytes) {
      line = `${JSON.stringify({ v: TRACE_VERSION, seq: this.seq, t: full.t, kind: "line_too_long", of: record.kind })}\n`;
    }
    if (this.bytes + Buffer.byteLength(line) + 512 > this.budget.maxBytes) return this.stop("size");
    this.append(line);
    return null;
  }

  /** Stores a screenshot or tree once by digest, only with opt-in. Its digest is returned either way. */
  putBlob(bytes: Uint8Array, kind: BlobKind): StoredBlob | Refusal {
    const digest = sha384(bytes);
    if (!this.options.keepCaptures) return { sha384: digest, bytes: bytes.byteLength };
    if (this.stopped) return this.stopped;
    const file = `${BLOB_DIR}/${digest}.${kind}`;
    const full = path.join(this.dir, file);
    if (existsSync(full)) return { sha384: digest, bytes: bytes.byteLength, file };
    if (this.files + 1 > this.budget.maxFiles) return this.stop("file count");
    if (this.bytes + bytes.byteLength + 512 > this.budget.maxBytes) return this.stop("size");
    writeFileSync(full, bytes, { flag: "wx" });
    this.files += 1;
    this.bytes += bytes.byteLength;
    return { sha384: digest, bytes: bytes.byteLength, file };
  }

  /** Stores an accessibility tree once by digest. A tree that did not change gives the same digest and file. */
  putTree(tree: unknown): StoredBlob | Refusal {
    return this.putBlob(Buffer.from(canonicalJson(tree)), "json");
  }

  /** A finished report beside the trace, counted against the same budget. */
  writeFile(name: "report.json", text: string): Refusal | null {
    if (this.stopped) return this.stopped;
    const size = Buffer.byteLength(text);
    if (this.bytes + size + 512 > this.budget.maxBytes) return this.stop("size");
    writeFileSync(path.join(this.dir, name), text, { flag: "wx" });
    this.bytes += size;
    this.files += 1;
    return null;
  }

  close(reason: string): void {
    if (this.stopped) return;
    this.append(`${JSON.stringify({ v: TRACE_VERSION, seq: this.seq, t: this.now() - this.started, kind: "end", reason: reason.slice(0, 64) })}\n`);
    this.stopped = refuse("budget_exceeded", "the trace is closed");
  }

  private stop(what: string): Refusal {
    const refusal = refuse("budget_exceeded", `the trace reached its ${what} limit and stopped recording`);
    this.append(`${JSON.stringify({ v: TRACE_VERSION, seq: this.seq, t: this.now() - this.started, kind: "stopped", code: refusal.code, detail: refusal.detail })}\n`);
    this.stopped = refusal;
    return refusal;
  }

  private append(line: string): void {
    appendFileSync(path.join(this.dir, TRACE_FILE), line);
    this.seq += 1;
    this.bytes += Buffer.byteLength(line);
  }
}

export interface ReadTrace {
  readonly lines: TraceLine[];
  /** Lines that were not JSON or not a trace line, not counting a torn last line. */
  readonly badLines: number;
  /** The last line had no newline and did not parse: a write was cut short. It is skipped. */
  readonly tornLastLine: boolean;
}

/** Reads a trace back. Outside data: every line is checked; nothing is ever rewritten. */
export function readTrace(dir: string): ReadTrace {
  const text = readFileSync(path.join(dir, TRACE_FILE), "utf8");
  const raw = text.split("\n");
  const endsClean = text.endsWith("\n");
  if (endsClean) raw.pop();
  const lines: TraceLine[] = [];
  let badLines = 0;
  let tornLastLine = false;
  raw.forEach((item, index) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(item);
    } catch {
      if (index === raw.length - 1 && !endsClean) tornLastLine = true;
      else badLines += 1;
      return;
    }
    const line = traceLine.safeParse(parsed);
    if (line.success) lines.push(line.data);
    else badLines += 1;
  });
  return { lines, badLines, tornLastLine };
}

/** Reads a stored file and checks it still has the digest it is named by. A changed file is refused. */
export function readBlob(dir: string, digest: string, kind: BlobKind): { ok: true; bytes: Buffer } | Refusal {
  if (!/^[0-9a-f]{96}$/.test(digest)) return refuse("digest_mismatch", "not a sha384 digest");
  let bytes: Buffer;
  try {
    bytes = readFileSync(path.join(dir, BLOB_DIR, `${digest}.${kind}`));
  } catch {
    return refuse("blob_missing", "the stored file is missing");
  }
  if (sha384(bytes) !== digest) return refuse("digest_mismatch", "the stored file no longer matches its digest");
  return { ok: true, bytes };
}
