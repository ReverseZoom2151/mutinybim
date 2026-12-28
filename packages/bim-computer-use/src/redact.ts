// SPDX-License-Identifier: Apache-2.0
//
// One redaction function for every trace writer (#3503). It runs before anything reaches disk. Typed and read text
// never lands in a trace; action names, refusal codes, capture ids, timings and digests stay readable.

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

function redactValue(key: string | null, value: unknown, depth: number): unknown {
  if (key !== null && isTextKey(key)) return redactedText(value);
  if (depth > 8) return "<redacted depth>";
  if (typeof value === "string") {
    if (key !== null && isUrlKey(key)) return redactUrl(value);
    if (key !== null && isOwnIdKey(key) && /^[A-Za-z0-9_-]{1,128}$/.test(value)) return value;
    return scrubSecrets(value);
  }
  if (Array.isArray(value)) return value.slice(0, 200).map((item) => redactValue(key, item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [childKey, child] of Object.entries(value)) out[childKey] = redactValue(childKey, child, depth + 1);
    return out;
  }
  return value;
}

/**
 * Redacts one trace record. A record marked `suppressed` (a step in a protected field or a private window) keeps only
 * that a step happened.
 */
export function redactTraceRecord(record: Readonly<Record<string, unknown>>): Record<string, unknown> {
  if (record.suppressed === true) {
    return { v: record.v, seq: record.seq, t: record.t, kind: "suppressed" };
  }
  return redactValue(null, record, 0) as Record<string, unknown>;
}
