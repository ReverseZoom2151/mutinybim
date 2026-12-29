// SPDX-License-Identifier: Apache-2.0
//
// One redaction function for every trace writer (#3503). It runs before anything reaches disk. Typed and read text
// never lands in a trace; action names, refusal codes, capture ids, timings and digests stay readable.

import { RefusedError, type RefusalCode } from "./refusal";

/** Words that mark a field as carrying text. Keys are split into words on camelCase and separators first. */
const TEXT_WORDS = new Set([
  "text", "value", "values", "name", "names", "label", "labels", "title", "description", "query", "password", "passwd",
  "token", "tokens", "cookie", "cookies", "secret", "secrets", "credential", "credentials", "key", "keys", "auth",
  "authorization", "session", "content", "body", "html", "typed", "input", "placeholder", "alt", "message", "snippet",
]);

export function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

export const isTextKey = (key: string): boolean => keyWords(key).some((word) => TEXT_WORDS.has(word));
const isUrlKey = (key: string): boolean => keyWords(key).some((word) => word === "url" || word === "href" || word === "origin");
/** Ids and digests we made ourselves stay exactly as written. */
const isOwnIdKey = (key: string): boolean => keyWords(key).some((word) => word === "sha384" || word === "digest" || word === "capture" || word === "id");

/** Keeps scheme, host and path; drops the query, the fragment and any credentials. */
export function redactUrl(raw: string): string {
  if (raw === "about:blank") return raw;
  try {
    const url = new URL(raw);
    if (url.protocol === "about:" || url.protocol === "data:" || url.protocol === "javascript:") return `${url.protocol}<redacted>`;
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return "<redacted url>";
  }
}

/** A second net, not the main defence: shapes of secrets scrubbed from any string that still reaches the trace. */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\b\d(?:[ -]?\d){12,18}\b/g, // card numbers
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, // cloud access key ids
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, // signed tokens
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
];

export function scrubSecrets(value: string): string {
  return SECRET_PATTERNS.reduce((text, pattern) => text.replace(pattern, "<secret>"), value);
}

const redactedText = (value: unknown): string =>
  typeof value === "string" ? `<redacted ${value.length} chars>` : "<redacted>";

export interface RedactOptions {
  /**
   * `fixture` leaves text fields readable for a run against the local fixture page. Only `TraceWriter.open` sets it,
   * after its own checks; URLs, secret shapes and suppressed steps are still redacted.
   */
  readonly text?: "redact" | "fixture";
}

function redactValue(key: string | null, value: unknown, depth: number, options: RedactOptions): unknown {
  if (key !== null && isTextKey(key) && options.text !== "fixture") return redactedText(value);
  if (depth > 8) return "<redacted depth>";
  if (typeof value === "string") {
    if (key !== null && isUrlKey(key)) return redactUrl(value);
    if (key !== null && isOwnIdKey(key) && /^[A-Za-z0-9_-]{1,128}$/.test(value)) return value;
    return scrubSecrets(value);
  }
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => redactValue(key, item, depth + 1, options));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [childKey, child] of Object.entries(value)) out[childKey] = redactValue(childKey, child, depth + 1, options);
    return out;
  }
  return value;
}

/**
 * Redacts one trace record. A record marked `suppressed` (a step in a protected field or a private window) keeps only
 * that a step happened.
 */
export function redactTraceRecord(record: Readonly<Record<string, unknown>>, options: RedactOptions = {}): Record<string, unknown> {
  if (record.suppressed === true) {
    return { v: record.v, seq: record.seq, t: record.t, kind: "suppressed" };
  }
  return redactValue(null, record, 0, options) as Record<string, unknown>;
}

/** An error name we can trust to be a type name, not text from the app or page. */
const ERROR_TYPE = /^[A-Z][A-Za-z0-9]{0,47}$/;

/**
 * What a trace may say about an error: its type, and for our own refusals the code and our own words. The message of
 * any other error can carry text from the app or page, so it is never kept.
 */
export function redactError(error: unknown): { errorType: string; code?: RefusalCode; detail?: string } {
  if (error instanceof RefusedError) return { errorType: "RefusedError", code: error.refusal.code, detail: error.refusal.detail };
  if (error instanceof Error) return { errorType: ERROR_TYPE.test(error.name) ? error.name : "Error" };
  return { errorType: typeof error };
}
