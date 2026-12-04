/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { asElementId, asRevision, canonicalBytes, DEFAULT_SETTINGS, payloadDigest, type DeterminationElement, type ModelState, type Question, type Sheet } from "@permitzip/bim-kernel";
import { runCoordinationHandoff } from "../src/coordination-handoff";

const meta = (id: string) => ({ id: asElementId(id), version: 1, authoredRev: {} });
const sheet = (id: string, number: string): Sheet => ({ ...meta(id), kind: "sheet", number, title: `${number} synthetic`,
  viewIds: [], partition: { level: "L1", zone: "documents", discipline: "general" } });
const question: Question = { ...meta("question-8"), kind: "question", number: "Q-8", status: "answered", type: "question",
  askOf: "design review", text: "Review the two records", anchor: { elementIds: [] } };
const decision = (id: string, value: number): DeterminationElement => ({ ...meta(id), kind: "determination",
  determination: { subject: { kind: "model" }, key: "coordination.clearance", value, unit: "mm", inputs: [], reasoning: "Synthetic source claim.",
    privateNote: "Do not include the mock estimate", decidedBy: "Synthetic party", confidence: "high", status: "recorded" } });

async function syntheticPdf(label: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([180, 90]);
  page.drawText(label, { x: 10, y: 50 });
  return doc.save();
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "coordination-handoff-e2e-"));
  const at = (name: string) => join(root, name);
  const put = async (name: string, body: unknown) => writeFile(at(name), JSON.stringify(body));
  const rows = [sheet("arch", "A-101"), sheet("mech", "M-301"), sheet("other", "S-300"), question, decision("d-arch", 1000), decision("d-mech", 1100)];
  const model: ModelState = { modelId: "local-handoff-test", revision: asRevision(4), settings: DEFAULT_SETTINGS, connections: [],
    elements: Object.fromEntries(rows.map((row) => [row.id, row])) };
  await put("model.json", model);
  const archPdf = await syntheticPdf("Architecture filing and query");
  const mechPdf = await syntheticPdf("Mechanical response and revision");
  await writeFile(at("filing.pdf"), archPdf);
  await writeFile(at("revision.pdf"), mechPdf);
  const sources = [
    { key: "filing", name: "Architecture filing", revision: "A", discipline: "architecture", classification: "coordination", file: "filing.pdf" },
    { key: "revision", name: "Mechanical revision", revision: "B", discipline: "mechanical", classification: "coordination", file: "revision.pdf" },
    { key: "mock-cost", name: "Private estimate name", revision: "D", discipline: "mechanical", classification: "commercial", file: "not-written.pdf" },
  ];
  const archRef = { key: "filing", revision: "A", digest: payloadDigest(archPdf), page: 1, mark: "A-101" };
  const mechRef = { key: "revision", revision: "B", digest: payloadDigest(mechPdf), page: 1, mark: "M-301" };
  const request = { name: "Synthetic Mechanical Package 01", discipline: "mechanical", model: "model.json", sources,
    sheets: ["A-101", "M-301"], references: [archRef, mechRef] };
  await put("handoff-request.json", request);
  await put("ledger-request.json", { model: "model.json", sources, rounds: [{ id: "round-8", questionId: question.id, evidence: [
    { stage: "filing", ref: archRef }, { stage: "query", ref: archRef }, { stage: "response", ref: mechRef }, { stage: "revised_drawing", ref: mechRef },
  ], decisions: [{ determinationId: "d-arch", source: archRef, signature: "arch.signature.json" }, { determinationId: "d-mech", source: mechRef, signature: "mech.signature.json" }] }] });
  const reviewers = await Promise.all(["architecture", "mechanical"].map(async (id) => {
    const pair = generateKeyPairSync("ed25519");
    await writeFile(at(`${id}.pem`), pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    return { id, name: `Synthetic ${id} reviewer`, disciplines: [id], publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }) };
  }));
  await put("roster.json", { schema: "local-coordination-trust/v1", reviewers });
  return { at, put, root, model, reviewers, request, mechPdf };
}

async function call(...args: string[]) {
  let out = "", error = "";
  const exit = await runCoordinationHandoff(args, { stdout: (text) => { out += text; }, stderr: (text) => { error += text; } });
  return { exit, error, data: out ? JSON.parse(out) : null };
}

it("creates a named local review, requires the identified authority and receipt, then releases the exact files only while sources are current", async () => {
  const f = await fixture();
  const { at } = f;
  const prepared = await call("prepare", at("handoff-request.json"), "--out", at("review"));
  expect(prepared).toMatchObject({ exit: 0, data: { status: "review", package: "Synthetic Mechanical Package 01" } });
  const digest = String(prepared.data.receipt);
  const inspection = await call("inspect", at("review"), "--receipt", digest);
  expect(inspection).toMatchObject({ exit: 0, data: { manifest: { packageName: f.request.name, modelRevision: 4 } } });
  expect(JSON.stringify(inspection.data)).not.toMatch(/Private estimate name|S-300|mock-cost/);
  await expect(stat(at("package"))).rejects.toMatchObject({ code: "ENOENT" });

  const trust = ["--trust", at("roster.json")];
  const approve = (id: string, key: string, reviewed: string) => call("approve", at("review"), "--receipt", reviewed, ...trust,
    "--signer", id, "--key", at(key), "--out", at("approval.json"));
  expect((await approve("mechanical", "mechanical.pem", `sha256:${"0".repeat(64)}`)).error).toMatch(/isn't the receipt/);
  expect((await approve("architecture", "architecture.pem", digest)).error).toMatch(/not authorized/);
  expect((await approve("mechanical", "architecture.pem", digest)).error).toMatch(/doesn't match/);
  expect(await approve("mechanical", "mechanical.pem", digest)).toMatchObject({ exit: 0 });
  const approval = JSON.parse((await readFile(at("approval.json"))).toString("utf8"));
  await f.put("approval.json", { ...approval, signature: { ...approval.signature, privateComment: "Do not include the mock estimate" } });

  const release = () => call("release", at("handoff-request.json"), "--review", at("review"), "--receipt", digest,
    ...trust, "--approval", at("approval.json"), "--out", at("package"));
  await writeFile(at("revision.pdf"), await syntheticPdf("Updated but not reviewed"));
  expect((await release()).error).toMatch(/no longer matches its pinned bytes/);
  await writeFile(at("revision.pdf"), f.mechPdf);
  await f.put("handoff-request.json", { ...f.request, references: f.request.references.map((r) => ({ ...r, page: 2 })) });
  expect((await release()).error).toMatch(/selection changed/);
  await f.put("handoff-request.json", f.request);
  await f.put("roster.json", { schema: "local-coordination-trust/v1", reviewers: f.reviewers.map((r) => ({ ...r, disciplines: [] })) });
  expect((await release()).error).toMatch(/authorized person/);
  await f.put("roster.json", { schema: "local-coordination-trust/v1", reviewers: f.reviewers });
  await expect(stat(at("package"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await release()).toMatchObject({ exit: 0, data: { receipt: digest, status: "saved_locally" } });
  expect((await readdir(at("package"))).sort()).toEqual(["approval.json", "handoff.pdf", "manifest.json", "page-1.pdf", "page-2.pdf"]);
  expect((await readFile(at("package/approval.json"))).toString("utf8")).not.toMatch(/mock estimate/);
  for (const name of ["handoff.pdf", "manifest.json", "page-1.pdf", "page-2.pdf"]) {
    expect(await readFile(at(`package/${name}`))).toEqual(await readFile(at(`review/${name}`)));
  }
  expect((await PDFDocument.load(await readFile(at("package/handoff.pdf")))).getPageCount()).toBe(2);
  expect((await release()).exit).toBe(1); // Existing directories are never overwritten.
  expect(await call("inspect", at("package"), "--receipt", digest, ...trust)).toMatchObject({ exit: 0, data: { status: "archived_approval_verified", approval: "verified" } });
  expect(await call("inspect", at("review"), "--receipt", digest, ...trust)).toMatchObject({ exit: 1 });
  expect(await call("inspect", at("package"))).toMatchObject({ exit: 0, data: { approval: "not_checked" } });
  const storedApproval = JSON.parse((await readFile(at("package/approval.json"))).toString("utf8"));
  const originalSignature = storedApproval.signature.signature;
  storedApproval.signature.signature = `${originalSignature[0] === "A" ? "B" : "A"}${originalSignature.slice(1)}`;
  await f.put("package/approval.json", storedApproval);
  expect((await call("inspect", at("package"), "--receipt", digest, ...trust)).error).toMatch(/archived approval does not verify/);
  storedApproval.signature.signature = originalSignature;
  await f.put("package/approval.json", storedApproval);
});

it("writes and inspects a one-round ledger with native IDs, two source files and cryptographically verified contradictory claims", async () => {
  const f = await fixture();
  const { at } = f;
  const trust = ["--trust", at("roster.json")];
  for (const [id, person] of [["arch", "architecture"], ["mech", "mechanical"]] as const) {
    const payload = await call("decision-payload", at("ledger-request.json"), "--round", "round-8", "--decision", `d-${id}`, "--out", at(`${id}.payload.json`));
    expect(payload.exit).toBe(0);
    expect(await call("sign-decision", at(`${id}.payload.json`), "--receipt", payload.data.receipt, ...trust, "--signer", person,
      "--key", at(`${person}.pem`), "--out", at(`${id}.signature.json`))).toMatchObject({ exit: 0 });
  }
  const written = await call("ledger", at("ledger-request.json"), ...trust, "--out", at("ledger.json"));
  expect(written).toMatchObject({ exit: 0, data: { rounds: 1, signedConflicts: 1 } });
  const read = await call("inspect", at("ledger.json"), "--receipt", written.data.receipt);
  expect(read).toMatchObject({ exit: 0, data: { ledger: { rounds: [{ id: "round-8", question: { id: "question-8" }, missingStages: [], differences: [{
    status: "signed_conflict", left: { determinationId: "d-arch", source: { key: "filing", page: 1 }, value: 1000 },
    right: { determinationId: "d-mech", source: { key: "revision", page: 1 }, value: 1100 },
  }] }] } } });
  expect(JSON.stringify(read.data)).not.toMatch(/mock estimate/);
  expect(await call("inspect", at("ledger.json"), "--receipt", written.data.receipt, ...trust)).toMatchObject({ exit: 0,
    data: { status: "archived_ledger_evidence_verified", signatureChecks: { valid: 2, invalid: 0, unverifiable: 0, not_signed: 0 } } });
  const untouched = JSON.parse((await readFile(at("model.json"))).toString("utf8"));
  expect(untouched).toEqual(f.model);

  const corrupted = JSON.parse((await readFile(at("ledger.json"))).toString("utf8"));
  corrupted.ledger.rounds[0].differences[0].left.value = 1100;
  await f.put("changed-ledger.json", corrupted);
  expect((await call("inspect", at("changed-ledger.json"), "--receipt", written.data.receipt)).error).toMatch(/no longer match/);
  const rehash = (payload: Record<string, unknown>) => {
    const { digest: _digest, ...body } = payload;
    return payloadDigest(canonicalBytes(body));
  };
  corrupted.ledger.digest = rehash(corrupted.ledger);
  corrupted.digest = rehash(corrupted);
  await f.put("changed-ledger.json", corrupted);
  expect((await call("inspect", at("changed-ledger.json"), "--receipt", corrupted.digest, ...trust)).error).toMatch(/disagreements don't match/);
});

it("drafts and stages only the exact authorized subset and invalidates a prior transmittal when the reviewed recipient or attachments change", async () => {
  const f = await fixture();
  const { at } = f;
  const trust = ["--trust", at("roster.json")];
  const prepared = await call("prepare", at("handoff-request.json"), "--out", at("base-review"));
  expect(prepared).toMatchObject({ exit: 0, data: { status: "review" } });
  const baseReceipt = prepared.data.receipt as string;
  const to = at("base-approval.json");
  expect(await call("approve", at("base-review"), "--receipt", baseReceipt, ...trust, "--signer", "mechanical",
    "--key", at("mechanical.pem"), "--out", to)).toMatchObject({ exit: 0 });
  const base = at("authorized-handoff");
  expect(await call("release", at("handoff-request.json"), "--review", at("base-review"), "--receipt", baseReceipt, ...trust,
    "--approval", to, "--out", base)).toMatchObject({ exit: 0, data: { status: "saved_locally" } });
  const basePdf = await readFile(join(base, "page-2.pdf"));
  const recipient = { id: "synthetic-consultant-1", name: "Synthetic Mechanical Reviewer", discipline: "mechanical" };
  const selection = { recipient, purpose: "review", attachments: ["page-2.pdf"] };
  await f.put("recipient.json", selection);
  const scope = [base, "--handoff-receipt", baseReceipt, ...trust, "--recipient", at("recipient.json")];
  const review = at("transmittal-review");
  expect(await call("transmittal-prepare", at("base-review"), ...scope.slice(1), "--out", review)).toMatchObject({ exit: 1 });
  await expect(stat(review)).rejects.toMatchObject({ code: "ENOENT" });
  const draft = await call("transmittal-prepare", ...scope, "--out", review);
  expect(draft).toMatchObject({ exit: 0, data: { status: "local_transmittal_review", attachments: [{ name: "page-2.pdf" }] } });
  const manifest = JSON.parse(await readFile(join(review, "transmittal.json"), "utf8"));
  expect(manifest).toMatchObject({ circulation: "local_unsent_draft", recipient, source: { handoffReceipt: baseReceipt },
    attachments: [{ name: "page-2.pdf", digest: payloadDigest(basePdf) }] });
  expect(await readdir(review)).toEqual(["delivery-note.txt", "transmittal.json"]);
  const note = await readFile(join(review, "delivery-note.txt"));
  expect(note.toString("utf8")).toContain("Synthetic Mechanical Reviewer");
  expect(note.toString("utf8")).not.toMatch(/page-1.pdf|Private estimate|\.pem/);
  const reviewFlags = ["--review", review, "--receipt", draft.data.receipt as string];
  const proof = at("transmittal-proof.json");
  expect(await call("transmittal-approve", ...scope, ...reviewFlags, "--signer", "mechanical", "--key", at("mechanical.pem"), "--out", proof))
    .toMatchObject({ exit: 0, data: { status: "transmittal_signed_locally" } });
  const exportDir = at("transmittal-out");
  const exportDraft = () => call("transmittal-export", ...scope, ...reviewFlags, "--approval", proof, "--out", exportDir);
  await f.put("recipient.json", { ...selection, recipient: { ...recipient, id: "synthetic-consultant-2" } });
  expect((await exportDraft()).error).toMatch(/recipient, note or selected attachments no longer match/);
  await expect(stat(exportDir)).rejects.toMatchObject({ code: "ENOENT" });
  await f.put("recipient.json", { ...selection, attachments: ["page-1.pdf"] });
  expect((await exportDraft()).error).toMatch(/recipient, note or selected attachments no longer match/);
  await f.put("recipient.json", { ...selection, recipient: { ...recipient, discipline: "architecture" } });
  expect((await exportDraft()).error).toMatch(/approved handoff discipline/);
  await f.put("recipient.json", selection);
  await writeFile(join(base, "page-2.pdf"), await syntheticPdf("Second synthetic revision"));
  expect((await exportDraft()).error).toMatch(/no longer matches its exact bytes/);
  await writeFile(join(base, "page-2.pdf"), basePdf);
  await writeFile(join(review, "delivery-note.txt"), "A separate note changed after this approval.");
  expect((await exportDraft()).error).toMatch(/recipient, note or selected attachments no longer match/);
  await writeFile(join(review, "delivery-note.txt"), note);
  await expect(stat(exportDir)).rejects.toMatchObject({ code: "ENOENT" });

  expect(await exportDraft()).toMatchObject({ exit: 0, data: { status: "transmittal_exported_locally_unsent", attachments: ["page-2.pdf"] } });
  expect((await readdir(exportDir)).sort()).toEqual(["delivery-note.txt", "page-2.pdf", "transmittal-approval.json", "transmittal.json"]);
  expect(await readFile(join(exportDir, "page-2.pdf"))).toEqual(basePdf);
  expect(await readFile(join(exportDir, "delivery-note.txt"))).toEqual(note);
  expect(await readFile(join(exportDir, "transmittal.json"))).toEqual(await readFile(join(review, "transmittal.json")));
  expect((await exportDraft()).exit).toBe(1);
}, 30_000);
