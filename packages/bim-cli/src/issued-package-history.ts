// SPDX-License-Identifier: Apache-2.0
import { lstat, mkdir, mkdtemp, open, readdir, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  canonicalBytes, identifyIssuedPackage, issuedPackageIndexSchema, issuedPackageScopePlan, issuedPackageScopeSchema,
  payloadDigest, readSignatureEnvelope, type IssuedPackageIndex,
} from "@permitzip/bim-kernel";
import { verifyArchivedHandoff } from "./coordination-handoff";
import { LocalCoordinationTrust, obj, str } from "./coordination-local-signatures";
import { verifyArchivedOriginal } from "./original-verification";

export const ISSUED_PACKAGE_HISTORY_USAGE = `
  handoff history preview <request.json> --archive <local-directory> --trust <roster.json>
  handoff history record <request.json> --archive <local-directory> --trust <roster.json> --receipt <digest> --key <private.pem>
  handoff history list <local-directory> --trust <roster.json>
  handoff history open <local-directory> --trust <roster.json> --slot <number> --receipt <digest>`;

const HASH = /^sha256:[a-f0-9]{64}$/;
const SLOT = /^(?!0000)\d{4}$/;
const JSON_CAP = 512 * 1024;
const FILE_CAP = 24 * 1024 * 1024;
const PACKET_CAP = 64 * 1024 * 1024;
const MAX_SLOTS = 256;
const EVIDENCE_PATHS = ["handoff", "verification", "verification/packet", "verification/review"] as const;
const INDEX_FILE = "index.json";
const ISSUER_FILE = "issuer.json";
type File = { readonly path: string; readonly bytes: Uint8Array };

function assert(condition: unknown, words: string): asserts condition {
  if (!condition) throw new Error(words);
}
const hash = (raw: unknown, name: string) => {
  const value = str(raw, name);
  assert(HASH.test(value), "Use a full sha256: receipt.");
  return value;
};
const json = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));

async function absent(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function directory(path: string) {
  const entry = await lstat(path);
  assert(entry.isDirectory() && !entry.isSymbolicLink(), "Select a real local history or evidence directory.");
  return path;
}

/** Use this handle's size and one extra byte to bound each read and reject a growing file. */
async function readFileBounded(path: string, limit: number) {
  const entry = await lstat(path);
  assert(entry.isFile() && !entry.isSymbolicLink(), "Select a regular local evidence file, not a link.");
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    assert(size > 0 && size <= limit, "The selected archive evidence is empty or over its size limit.");
    const bytes = Buffer.allocUnsafe(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    assert(offset === size, "An evidence file changed size during the read.");
    return bytes.subarray(0, size);
  } finally { await handle.close(); }
}

const readJson = async (path: string) => json(await readFileBounded(path, JSON_CAP));
function budget() {
  let total = 0;
  return async (path: string) => {
    const bytes = await readFileBounded(path, Math.min(PACKET_CAP - total, path.endsWith(".json") ? JSON_CAP : FILE_CAP));
    total += bytes.byteLength;
    return bytes;
  };
}
const ordered = (files: readonly File[]) => [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const pinsOf = (files: readonly File[]) => ordered(files).map(({ path, bytes }) => ({ path, bytes: bytes.byteLength, digest: payloadDigest(bytes) }));

async function evidence(
  refs: Pick<IssuedPackageIndex, "packageReceipt" | "originalReceipt" | "reportReceipt">,
  trust: LocalCoordinationTrust, handoff: (name: string) => Promise<Uint8Array>, verification: (name: string) => Promise<Uint8Array>,
) {
  const release = await verifyArchivedHandoff(handoff, refs.packageReceipt, trust);
  const original = await verifyArchivedOriginal(verification, refs.originalReceipt, refs.reportReceipt, trust);
  const printable = release.manifest.packagePdf;
  assert(printable.digest === original.manifest.original.digest && printable.bytes === original.manifest.original.bytes &&
    release.manifest.modelId === original.manifest.modelId && release.manifest.targetDiscipline === original.manifest.discipline,
  "The independently verified original must be this exact handoff PDF, model and discipline.");
  const files = ordered([
    ...release.files.map(({ name, bytes }) => ({ path: `handoff/${name}`, bytes })),
    ...original.files.map(({ name, bytes }) => ({ path: `verification/${name}`, bytes })),
  ]);
  return { files, approvals: { handoffReviewer: release.signer, originalAuthor: original.author, independentVerifier: original.verifier,
    originalScope: original.manifest.scope }, release: release.manifest, original: original.manifest, revisionIssue: release.revisionIssue };
}

type Evidence = Awaited<ReturnType<typeof evidence>>;
function metadataFrom(value: Evidence) {
  const revised = value.revisionIssue;
  return {
    projectId: value.original.projectId, modelId: value.release.modelId, modelRevision: value.release.modelRevision,
    discipline: value.release.targetDiscipline, approvals: value.approvals,
    original: { ...value.original.original, revision: value.original.revision },
    sources: value.release.sources, sheets: value.release.sheets.map(({ pdf: _pdf, ...sheet }) => sheet),
    files: pinsOf(value.files),
    ...(revised ? { revisionIssue: { reviewId: revised.reviewId, primary: revised.primary, ...(revised.companion ? { companion: revised.companion } : {}) } } : {}),
  };
}

async function archivedIndex(root: string, slot: string, trust: LocalCoordinationTrust, wanted?: string) {
  assert(SLOT.test(slot), "Use a four-digit issue slot, such as 0001.");
  const home = await directory(join(root, slot));
  const bytes = await readFileBounded(join(home, INDEX_FILE), JSON_CAP);
  const index = issuedPackageIndexSchema.parse(json(bytes));
  const { receipt } = identifyIssuedPackage(index);
  assert(payloadDigest(bytes) === receipt && index.slot === slot, "The signed index no longer matches its file or its pinned slot.");
  assert(!wanted || wanted === receipt, "That is not the selected issue index receipt.");
  const envelope = readSignatureEnvelope(await readJson(join(home, ISSUER_FILE)));
  assert(envelope.ok, "The archived issue has no readable issuer signature.");
  const checked = await trust.identities.verifyEnvelope(envelope.value, bytes);
  assert(checked.status === "valid" && checked.signer.subject === index.scope.issuer && trust.canApprove(checked.signer, index.discipline),
    "The archived index does not verify for this issuer and local discipline roster.");
  return { index, receipt, home };
}

type Archived = Awaited<ReturnType<typeof archivedIndex>>;
const ref = ({ index, receipt }: Archived) => ({ slot: index.slot, receipt });
const compatible = (a: IssuedPackageIndex, b: IssuedPackageIndex) => a.projectId === b.projectId &&
  a.modelId === b.modelId && a.discipline === b.discipline && a.scope.series === b.scope.series;
function follows(older: Archived, newer: Archived) {
  const prev = newer.index.scope.supersedes;
  assert(prev?.slot === older.index.slot && prev.receipt === older.receipt && compatible(older.index, newer.index),
    "This issue does not follow the exact previous index and series.");
  assert(newer.index.original.digest !== older.index.original.digest, "A superseding issue needs new original bytes with its own reviews.");
  const oldDrawing = older.index.revisionIssue, newDrawing = newer.index.revisionIssue;
  if (oldDrawing) {
    const same = (a: object, b: object) => payloadDigest(canonicalBytes(a)) === payloadDigest(canonicalBytes(b));
    assert(newDrawing && newDrawing.reviewId !== oldDrawing.reviewId && same(oldDrawing.primary.after, newDrawing.primary.before) &&
      ((!oldDrawing.companion && !newDrawing.companion) || (oldDrawing.companion && newDrawing.companion &&
       same(oldDrawing.companion.after, newDrawing.companion.before))),
    "A superseding drawing issue must continue the exact earlier source revision and paired PDF pins.");
  }
}

async function indices(root: string, trust: LocalCoordinationTrust) {
  const names = (await readdir(root)).filter((name) => SLOT.test(name)).sort();
  assert(names.length <= MAX_SLOTS, "Inspect a history of at most 256 issue slots.");
  const history: Archived[] = [];
  for (const [i, name] of names.entries()) {
    assert(name === String(i + 1).padStart(4, "0"), "The issued history has a missing numbered slot. Restore it from the exact archive.");
    const found = await archivedIndex(root, name, trust);
    const prev = history.at(-1);
    if (prev) follows(prev, found);
    else assert(!found.index.scope.supersedes, "The first issue has no predecessor.");
    history.push(found);
  }
  return history;
}

async function recheckFiles(archive: Archived, trust: LocalCoordinationTrust) {
  for (const dir of EVIDENCE_PATHS) await directory(join(archive.home, dir));
  const read = budget();
  const result = await evidence(archive.index, trust, (name) => read(join(archive.home, "handoff", name)),
    (name) => read(join(archive.home, "verification", name)));
  const current = metadataFrom(result);
  const { schema: _schema, scope: _scope, slot: _slot, packageReceipt: _packageReceipt, originalReceipt: _originalReceipt,
    reportReceipt: _reportReceipt, ...saved } = archive.index;
  assert(payloadDigest(canonicalBytes(current)) === payloadDigest(canonicalBytes(saved)),
    "The archived evidence and selected source pins no longer match the signed issue index.");
  return { files: result.files, revisionIssue: result.revisionIssue };
}

async function prepare(input: string, archive: string, trust: LocalCoordinationTrust) {
  const request = obj(await readJson(input), "The issue history request");
  const scope = issuedPackageScopeSchema.parse(request.scope);
  const plan = issuedPackageScopePlan(scope);
  const history = await indices(archive, trust);
  const head = history.at(-1);
  assert(history.length < MAX_SLOTS, "This history already contains 256 issue slots.");
  assert(head ? (scope.supersedes?.slot === head.index.slot && scope.supersedes.receipt === head.receipt) : !scope.supersedes,
    "Review the current history and name its exact highest slot and receipt to supersede it.");
  assert(!history.some(({ index }) => index.scope.issueName.toLowerCase() === scope.issueName.toLowerCase()),
    "That issue name is already in this history. Give the new release a distinct name.");
  const to = (x: unknown, description: string) => resolve(dirname(resolve(input)), str(x, description));
  const handoff = await directory(to(request.handoff, "the released handoff directory"));
  const packet = await directory(to(request.packet, "the verified original packet"));
  const review = await directory(to(request.review, "the independent review directory"));
  const author = to(request.author, "the signed author record");
  const verifier = to(request.verifier, "the signed verifier record");
  const refs = {
    packageReceipt: hash(request.packageReceipt, "the released handoff receipt"),
    originalReceipt: hash(request.originalReceipt, "the verified original receipt"),
    reportReceipt: hash(request.reportReceipt, "the reviewed report receipt"),
  };
  const verifiedPaths = new Map([
    ["packet/original.json", join(packet, "original.json")], ["packet/original.bin", join(packet, "original.bin")],
    ["review/report.json", join(review, "report.json")], ["review/report.bin", join(review, "report.bin")],
    ["author.json", author], ["verifier.json", verifier],
  ]);
  const read = budget();
  const data = await evidence(refs, trust, (name) => read(join(handoff, name)), (name) => {
    const path = verifiedPaths.get(name);
    assert(path, "A verifier named a file outside the local packet.");
    return read(path);
  });
  const index: IssuedPackageIndex = { schema: "issued-package-index/v1", slot: plan.slot, scope, ...refs, ...metadataFrom(data) };
  const next = identifyIssuedPackage(index);
  if (head) {
    follows(head, { index, receipt: next.receipt, home: "" });
    assert(!history.some((old) => old.index.original.digest === index.original.digest),
      "A superseding release must not reuse an earlier signed original.");
    await recheckFiles(head, trust);
  }
  return { index, ...next, files: data.files };
}

async function save(archive: string, slot: string, files: readonly File[]) {
  const home = join(archive, slot);
  assert(!await absent(home), "That issue slot is already occupied. Review the current history again.");
  const stage = await mkdtemp(join(archive, ".issue-pending-"));
  const made: string[] = [];
  const added: string[] = [];
  try {
    for (const dir of EVIDENCE_PATHS) {
      const at = join(stage, dir);
      await mkdir(at, { mode: 0o700 });
      made.push(at);
    }
    for (const file of files) {
      const at = join(stage, file.path);
      // Only fixed paths produced above from verified packet filenames reach here.
      added.push(at);
      await writeFile(at, file.bytes, { flag: "wx", mode: 0o600, flush: true });
    }
    // Another writer may have taken this slot. A complete, nonempty directory is never overwritten.
    await rename(stage, home);
  } catch (error) {
    // Remove only the new, known files and folders from this invocation's staging directory.
    for (const path of added) await unlink(path).catch(() => undefined);
    for (const path of made.reverse()) await rmdir(path).catch(() => undefined);
    await rmdir(stage).catch(() => undefined);
    throw error;
  }
  return home;
}

function options(args: readonly string[], allowed: readonly string[]) {
  const parsed = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const name = args[i]!;
    if (name === "--json" && !parsed.has(name)) { parsed.set(name, "yes"); continue; }
    const value = args[++i];
    assert(name.startsWith("--") && allowed.includes(name.slice(2)) && !parsed.has(name) && value && !value.startsWith("--"),
      `Unknown, repeated or missing option ${name}.`);
    parsed.set(name, value);
  }
  return (key: string) => str(parsed.get(`--${key}`), `--${key}`);
}

async function perform(action: string, input: string, argv: readonly string[]) {
  const allowed: Readonly<Record<string, readonly string[]>> = {
    preview: ["archive", "trust"], record: ["archive", "trust", "receipt", "key"],
    list: ["trust"], open: ["trust", "slot", "receipt"],
  };
  assert(Object.hasOwn(allowed, action), "Use handoff history preview, record, list or open.");
  const opt = options(argv, allowed[action]!);
  const trust = new LocalCoordinationTrust(await readJson(opt("trust")));
  const archive = await directory(resolve(action === "preview" || action === "record" ? opt("archive") : input));
  if (action === "list") {
    const history = await indices(archive, trust);
    return { status: "index_signatures_checked", issues: history.map((row, i) => ({
      ...ref(row), name: row.index.scope.issueName, revision: row.index.original.revision, supersedes: row.index.scope.supersedes ?? null,
      supersededBy: history[i + 1] ? ref(history[i + 1]!) : null,
    })), note: "Open a selected issue to verify its archived files. No live sources were read." };
  }
  if (action === "open") {
    const slot = opt("slot");
    const current = await archivedIndex(archive, slot, trust, hash(opt("receipt"), "the issue receipt"));
    const { files, revisionIssue } = await recheckFiles(current, trust);
    const next = String(Number(slot) + 1).padStart(4, "0");
    let supersededBy: ReturnType<typeof ref> | null = null;
    let successorCheck: string = "no_next_slot";
    if (await absent(join(archive, next))) {
      try {
        const successor = await archivedIndex(archive, next, trust);
        follows(current, successor);
        supersededBy = ref(successor);
        successorCheck = "signed_successor";
      } catch {
        successorCheck = "next_slot_unverified";
      }
    }
    return { status: "archived_issue_verified", ...ref(current), directory: current.home, index: current.index, supersededBy, successorCheck,
      ...(revisionIssue ? { revisionIssue } : {}),
      files: files.map(({ path }) => path), note: "Verified this archived package without its live model or original source files. Distribution is recorded, not performed." };
  }
  const prepared = await prepare(input, archive, trust);
  if (action === "preview") return { status: "review_only", receipt: prepared.receipt, index: prepared.index };
  assert(hash(opt("receipt"), "the reviewed issue receipt") === prepared.receipt,
    "The issue scope, source evidence or history changed. Review the exact package again.");
  const signature = trust.sign(prepared.index.scope.issuer, await readFileBounded(opt("key"), JSON_CAP), prepared.bytes, prepared.index.discipline);
  const home = await save(archive, prepared.index.slot, [
    ...prepared.files, { path: INDEX_FILE, bytes: prepared.bytes }, { path: ISSUER_FILE, bytes: canonicalBytes(signature) },
  ]);
  return { status: "issued_archive_saved_locally", slot: prepared.index.slot, receipt: prepared.receipt, directory: home,
    files: [INDEX_FILE, ISSUER_FILE, ...prepared.files.map(({ path }) => path)], distributed: false };
}

export async function runIssuedPackageHistory(
  args: readonly string[], io: { stdout(text: string): void; stderr(text: string): void },
): Promise<number> {
  const [action, input, ...flags] = args;
  if (!action || ["help", "--help", "-h"].includes(action)) { io.stdout(ISSUED_PACKAGE_HISTORY_USAGE); return 0; }
  try {
    assert(input && !input.startsWith("--"), "Name the local request or archive first.");
    io.stdout(JSON.stringify(await perform(action, input, flags), null, 2));
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
