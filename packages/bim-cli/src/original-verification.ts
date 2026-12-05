// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { canonicalBytes, independentReviewReportSchema, MAX_ORIGINAL_PROOF_BYTES, originalAuthorRecord,
  originalVerificationPlan, originalVerificationScopeSchema, originalVerifierRecord, payloadDigest, signoffSignedBytes,
  readSignatureEnvelope, verifySignoffChainWithSignatures, type SignoffRecord, type VerifyOutcome } from "@permitzip/bim-kernel";
import { LocalCoordinationTrust, obj, str } from "./coordination-local-signatures";

export const ORIGINAL_VERIFICATION_USAGE = `
  verification prepare <request.json> --out <new-packet-dir>
  verification author <packet-dir> --receipt <digest> --trust <roster.json> --signer <id> --key <private.pem> --out <author.json>
  verification report <packet-dir> --receipt <digest> --trust <roster.json> --author <author.json> --reviewer <id> --report <file> --report-digest <digest> --out <new-review-dir>
  verification verify <packet-dir> --receipt <digest> --trust <roster.json> --author <author.json> --review <review-dir> --report-receipt <digest> --signer <id> --key <private.pem> --out <verifier.json>
  verification inspect <packet-dir> --receipt <digest> --trust <roster.json> --author <author.json> [--review <review-dir> --report-receipt <digest> [--verifier <verifier.json>]] [--current <request.json>]`;

const json = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, "utf8"));
const newFile = (name: string, bytes: Uint8Array) => writeFile(name, bytes, { flag: "wx", mode: 0o600 });
async function exactFile(path: string, expected: { readonly digest: string; readonly bytes?: number }) {
  const file = await stat(path);
  if (!file.isFile() || !file.size || file.size > MAX_ORIGINAL_PROOF_BYTES) throw new Error("Select exact original or report bytes under 20 MB.");
  const bytes = await readFile(path);
  if (bytes.length > MAX_ORIGINAL_PROOF_BYTES || (expected.bytes !== undefined && expected.bytes !== bytes.length) || payloadDigest(bytes) !== expected.digest) {
    throw new Error("The selected file no longer matches its pinned bytes.");
  }
  return bytes;
}

async function fromRequest(path: string) {
  const request = obj(await json(path), "The original verification request");
  const { originalFile, ...input } = request;
  const scope = originalVerificationScopeSchema.parse(input);
  const bytes = await exactFile(resolve(dirname(resolve(path)), str(originalFile, "the original file")), scope.original);
  return { plan: originalVerificationPlan(scope), bytes };
}

function packetPlan(raw: unknown, receipt: string) {
  const original = obj(raw, "The original manifest");
  const { schema, ...scope } = original;
  if (schema !== "original-verification/v1") throw new Error("Select a prepared original verification packet.");
  const plan = originalVerificationPlan(originalVerificationScopeSchema.parse(scope));
  if (plan.digest !== receipt) throw new Error("The original receipt doesn't match this revision and scope.");
  return plan;
}

async function loadPacket(path: string, receipt: string) {
  const plan = packetPlan(await json(join(path, "original.json")), receipt);
  await exactFile(join(path, "original.bin"), plan.manifest.original);
  return plan;
}

type Plan = Awaited<ReturnType<typeof loadPacket>>;
const compare = (loaded: unknown, expected: SignoffRecord): SignoffRecord => {
  const record = obj(loaded, "The signed step");
  if (record.recordHash !== expected.recordHash || record.actorUserId !== expected.actorUserId) {
    throw new Error("The signed step belongs to another original, scope, role or report.");
  }
  return record as unknown as SignoffRecord;
};
const readAuthor = async (path: string, plan: Plan) => {
  const raw = obj(await json(path), "The author signature step");
  return compare(raw, originalAuthorRecord(plan, str(raw.actorUserId, "the author id")));
};

async function checkedChain(records: readonly SignoffRecord[], trust: LocalCoordinationTrust, discipline: string) {
  const result = await verifySignoffChainWithSignatures(records, async (envelope, bytes): Promise<VerifyOutcome> => {
    const checked = await trust.identities.verifyEnvelope(envelope, bytes);
    if (checked.status === "valid" && !trust.canApprove(checked.signer, discipline)) {
      return { status: "invalid", reason: "This reviewer is not in the reviewed local discipline roster." };
    }
    return checked;
  });
  if (!result.chain.ok || result.signatures.some(({ status }) => status !== "valid")) {
    throw new Error("The signed sequence does not verify for this exact original and local roster.");
  }
  return result.signatures.map((outcome) => outcome.status === "valid" ? outcome.signer.subject : null);
}

/** Recheck the exact G27 original, independent report and two signatures for a portable issue history. */
export async function verifyArchivedOriginal(
  read: (path: string) => Promise<Uint8Array>, receipt: string, reportReceipt: string, trust: LocalCoordinationTrust,
) {
  const files: { name: string; bytes: Uint8Array }[] = [];
  const capture = async (name: string) => {
    const bytes = await read(name);
    files.push({ name, bytes });
    return bytes;
  };
  const parsed = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const requireCanonical = (bytes: Uint8Array, value: unknown) => {
    if (payloadDigest(bytes) !== payloadDigest(canonicalBytes(value))) throw new Error("The archived verification evidence is not the exact local packet.");
  };
  const manifestBytes = await capture("packet/original.json");
  const plan = packetPlan(parsed(manifestBytes), receipt);
  requireCanonical(manifestBytes, plan.manifest);
  const original = await capture("packet/original.bin");
  const verifyPin = (bytes: Uint8Array, pin: { bytes: number; digest: string }) => {
    if (bytes.length !== pin.bytes || payloadDigest(bytes) !== pin.digest) throw new Error("The archived original or review report changed after verification.");
  };
  verifyPin(original, plan.manifest.original);
  const signed = (bytes: Uint8Array, expected: SignoffRecord) => {
    const record = compare(parsed(bytes), expected);
    const sig = readSignatureEnvelope(record.signatureEnvelope);
    if (!sig.ok) throw new Error("A signed original or reviewer record is missing its exact signature.");
    requireCanonical(bytes, { ...expected, signatureEnvelope: sig.value });
    return record;
  };
  const authorBytes = await capture("author.json");
  const rawAuthor = obj(parsed(authorBytes), "The archived author");
  const author = signed(authorBytes, originalAuthorRecord(plan, str(rawAuthor.actorUserId, "the archived author id")));
  const reportBytes = await capture("review/report.json");
  const report = independentReviewReportSchema.parse(parsed(reportBytes));
  requireCanonical(reportBytes, report);
  if (payloadDigest(reportBytes) !== reportReceipt) throw new Error("The archived report does not match the reviewed receipt.");
  verifyPin(await capture("review/report.bin"), report.report);
  const verifier = signed(await capture("verifier.json"), originalVerifierRecord(plan, author, report, report.selectedVerifier));
  await checkedChain([author, verifier], trust, plan.manifest.discipline);
  return { manifest: plan.manifest, author: author.actorUserId, verifier: verifier.actorUserId, files };
}

function flags(args: readonly string[], allowed: readonly string[]) {
  const seen = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const name = args[i]!, value = args[++i];
    if (!name.startsWith("--") || !allowed.includes(name.slice(2)) || seen.has(name.slice(2)) || !value || value.startsWith("--")) {
      throw new Error(`Unknown, repeated or missing option ${name}.`);
    }
    seen.set(name.slice(2), value);
  }
  return seen;
}

async function perform(action: string, input: string, argv: readonly string[]) {
  const supported: Readonly<Record<string, readonly string[]>> = {
    prepare: ["out"],
    author: ["receipt", "trust", "signer", "key", "out"],
    report: ["receipt", "trust", "author", "reviewer", "report", "report-digest", "out"],
    verify: ["receipt", "trust", "author", "review", "report-receipt", "signer", "key", "out"],
    inspect: ["receipt", "trust", "author", "review", "report-receipt", "verifier", "current"],
  };
  if (!Object.hasOwn(supported, action)) throw new Error("Use mutiny verification --help to see the local sequence.");
  const opts = flags(argv, supported[action]!);
  const required = (name: string) => str(opts.get(name), `--${name}`);
  if (action === "prepare") {
    const { plan, bytes } = await fromRequest(input);
    const out = required("out");
    await mkdir(out, { mode: 0o700 });
    await newFile(join(out, "original.bin"), bytes);
    await newFile(join(out, "original.json"), canonicalBytes(plan.manifest));
    return { status: "original_preserved_unsigned", receipt: plan.digest, directory: out };
  }
  const plan = await loadPacket(input, required("receipt"));
  const trust = new LocalCoordinationTrust(await json(required("trust")));
  const discipline = plan.manifest.discipline;
  const sign = async (record: SignoffRecord) => {
    const sig = trust.sign(record.actorUserId, await readFile(required("key")), signoffSignedBytes(record), discipline);
    const out = required("out");
    await newFile(out, canonicalBytes({ ...record, signatureEnvelope: sig }));
    return out;
  };
  if (action === "author") {
    const record = originalAuthorRecord(plan, required("signer"));
    return { status: "author_signed_locally", receipt: plan.digest, evidence: await sign(record) };
  }
  const author = await readAuthor(required("author"), plan);
  await checkedChain([author], trust, discipline);
  if (action === "report") {
    const reportBytes = await exactFile(required("report"), { digest: required("report-digest") });
    const report = independentReviewReportSchema.parse({ schema: "independent-review-report/v1", originalReceipt: plan.digest,
      authorRecordHash: author.recordHash, selectedVerifier: required("reviewer"), report: { digest: payloadDigest(reportBytes), bytes: reportBytes.length } });
    // Validates separation and pins before storing the unsigned report; the key is not used here.
    originalVerifierRecord(plan, author, report, report.selectedVerifier);
    const to = required("out");
    await mkdir(to, { mode: 0o700 });
    await newFile(join(to, "report.bin"), reportBytes);
    await newFile(join(to, "report.json"), canonicalBytes(report));
    return { status: "report_recorded_not_signed", receipt: plan.digest, reportReceipt: payloadDigest(canonicalBytes(report)), directory: to };
  }
  const review = opts.get("review");
  const verifier = opts.get("verifier");
  const standing = { author: author.actorUserId, originalReceipt: plan.digest, discipline, scope: plan.manifest.scope,
    revision: plan.manifest.revision };
  const current = opts.get("current");
  const appliesTo = current ? ((await fromRequest(current)).plan.digest === plan.digest ? "matches_selected_original" : "different_selected_original") : "archived_only";
  if (!review) {
    if (verifier || opts.has("report-receipt") || action === "verify") throw new Error("Provide the original review directory and report receipt.");
    return { status: "author_signed_only", ...standing, appliesTo };
  }
  const report = independentReviewReportSchema.parse(await json(join(review, "report.json")));
  const reportReceipt = payloadDigest(canonicalBytes(report));
  if (reportReceipt !== required("report-receipt")) throw new Error("The report no longer matches its reviewed receipt.");
  await exactFile(join(review, "report.bin"), report.report);
  if (action === "verify") {
    const record = originalVerifierRecord(plan, author, report, required("signer"));
    return { status: "independent_verifier_signed_locally", ...standing, reportReceipt, evidence: await sign(record) };
  }
  const expected = originalVerifierRecord(plan, author, report, report.selectedVerifier);
  if (!verifier) return { status: "report_recorded_not_signed", ...standing, reportReceipt, selectedVerifier: report.selectedVerifier, appliesTo };
  const seen = compare(await json(verifier), expected);
  await checkedChain([author, seen], trust, discipline);
  return { status: appliesTo === "different_selected_original" ? "verified_archived_not_current" : "independently_verified_locally",
    ...standing, verifier: expected.actorUserId, reportReceipt, appliesTo };
}

export async function runOriginalVerification(argv: readonly string[], io: { stdout(text: string): void; stderr(text: string): void }): Promise<number> {
  const [action, input, ...args] = argv;
  if (!action || ["help", "-h", "--help"].includes(action)) { io.stdout(ORIGINAL_VERIFICATION_USAGE); return 0; }
  try {
    if (!input || input.startsWith("--")) throw new Error("Name the local request or prepared packet.");
    const receipt = await perform(action, input, args);
    io.stdout(JSON.stringify(receipt, null, 2));
    return "appliesTo" in receipt && receipt.appliesTo === "different_selected_original" ? 1 : 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
