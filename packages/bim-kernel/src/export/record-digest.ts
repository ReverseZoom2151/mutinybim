import { z } from "zod";
import { parseDigest, payloadDigest, toHex } from "../authorship/canonical";
import { sha384 } from "../authorship/sha384";

/**
 * The digest an export record carries for its file's bytes (#3581). New
 * records name `sha384:<hex>`, as docs/CRYPTOGRAPHY.md asks of new content
 * digests. Records written before it name `sha256`: the kernel row as
 * `digest: "sha256:<hex>"`, and a host's per-file receipt as a bare
 * `sha256: "<hex>"`. For one release a reader accepts both and a writer
 * gives both; after that, writers stop giving `sha256` and readers keep
 * reading it from older saved records.
 */
export const EXPORT_RECORD_DIGEST_ALGORITHM = "sha384";

/** What an export record digest is written as. */
export type ExportRecordDigest = `sha384:${string}`;

const SHA384_DIGEST = /^sha384:[0-9a-f]{96}$/;
const SHA256_DIGEST = /^sha256:[0-9a-f]{64}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** `sha384:<hex>` of a file's exact bytes, as new export records write it. */
export function exportRecordDigest(bytes: Uint8Array): ExportRecordDigest {
  // Large binary exports can exceed 100 MB: Node hashes the exact view natively.
  // Browsers, sandboxes and older Node use the synchronous portable path.
  if (bytes.byteLength >= 65536 && typeof process !== "undefined" && typeof process.getBuiltinModule === "function") {
    return `sha384:${process.getBuiltinModule("node:crypto").createHash("sha384").update(bytes).digest("hex")}`;
  }
  return `sha384:${toHex(sha384(bytes))}`;
}

/**
 * The digest fields of a stored export record. Every other field is kept
 * (`looseObject`), so a newer record never breaks an older reader. A field
 * of the wrong type fails here, and never reads as absent.
 */
const storedDigestFields = z.looseObject({
  digest: z.string().optional(),
  sha256: z.string().optional(),
});

/** What a stored export record says about its bytes, or why it can't be read. */
export type ExportRecordDigestRead =
  | {
    readonly ok: true;
    /** `sha384:<hex>`, or `sha256:<hex>` for a record written before #3581. */
    readonly digest: string;
    readonly algorithm: "sha384" | "sha256";
    /** True when the record names only a sha256 digest. */
    readonly legacy: boolean;
    /** The transition release's `sha256` field beside a sha384 `digest`, as `sha256:<hex>`. */
    readonly alsoSha256?: string;
  }
  | { readonly ok: false; readonly problem: string };

/**
 * Read the digest of a stored export record: a kernel export row, or a host's
 * per-file receipt (`exported_files[]`, a persisted copy receipt). It reads
 * `digest` (`sha384:<hex>`, or the older `sha256:<hex>`) and, when there is
 * none, the older bare `sha256` field. An unknown algorithm, a malformed or
 * wrongly typed field, two digests that disagree, or no digest at all is a
 * problem in words: never an empty or a trusted record.
 *
 * @param record - The record as parsed from stored JSON or a server answer.
 * @param where - Names the record in a problem, e.g. `export record "model.ifc"`.
 */
export function readExportRecordDigest(record: unknown, where = "This export record"): ExportRecordDigestRead {
  const parsed = storedDigestFields.safeParse(record);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return { ok: false, problem: typeof field === "string" ? `${where} has a damaged ${field} field.` : `${where} is not an object.` };
  }
  const { digest, sha256 } = parsed.data;
  if (sha256 !== undefined && !SHA256_HEX.test(sha256)) {
    return { ok: false, problem: `${where} has a damaged sha256 field: it should be 64 lowercase hex digits.` };
  }
  if (digest !== undefined) {
    const named = parseDigest(digest);
    if (SHA384_DIGEST.test(digest)) {
      return { ok: true, digest, algorithm: "sha384", legacy: false, ...(sha256 !== undefined ? { alsoSha256: `sha256:${sha256}` } : {}) };
    }
    if (SHA256_DIGEST.test(digest)) {
      if (sha256 !== undefined && `sha256:${sha256}` !== digest) return { ok: false, problem: `${where} names two sha256 digests that disagree.` };
      return { ok: true, digest, algorithm: "sha256", legacy: true };
    }
    if (named && named.alg !== "sha384" && named.alg !== "sha256") {
      return { ok: false, problem: `${where} names a ${named.alg} digest. Export records use sha384, or sha256 for older records.` };
    }
    return { ok: false, problem: `${where} has a damaged digest: it should be sha384: and 96 lowercase hex digits.` };
  }
  if (sha256 !== undefined) return { ok: true, digest: `sha256:${sha256}`, algorithm: "sha256", legacy: true };
  return { ok: false, problem: `${where} has no digest.` };
}

/**
 * Check a file's bytes against its stored export record, by the algorithm the
 * record names (sha384, or sha256 for an older record), and the `sha256` beside
 * a sha384 digest too when a transition record has both. Null when they match;
 * otherwise the problem in words, including every problem `readExportRecordDigest` finds.
 */
export function exportRecordDigestProblem(record: unknown, bytes: Uint8Array, where = "This export record"): string | null {
  const read = readExportRecordDigest(record, where);
  if (!read.ok) return read.problem;
  const actual = read.algorithm === "sha384" ? exportRecordDigest(bytes) : payloadDigest(bytes);
  if (actual !== read.digest) return `${where} does not match the file: its ${read.algorithm} digest differs.`;
  // A transition record names both: neither may disagree with the bytes.
  if (read.alsoSha256 !== undefined && payloadDigest(bytes) !== read.alsoSha256) return `${where} does not match the file: its sha256 digest differs.`;
  return null;
}
