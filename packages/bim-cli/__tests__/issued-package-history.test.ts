/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { asElementId, asRevision, canonicalBytes, DEFAULT_SETTINGS, payloadDigest, type IssuedPackageScope, type ModelState, type Sheet } from "@permitzip/bim-kernel";
import { runMutiny, type MutinyIo } from "../src/cli";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "mutiny-issued-history-"));
  const at = (...path: string[]) => join(root, ...path);
  const put = async (path: string, value: unknown) => writeFile(at(path), JSON.stringify(value));
  const archive = at("history");
  await mkdir(archive);
  const reviewers = await Promise.all(["author", "reviewer", "issuer"].map(async (id) => {
    const pair = generateKeyPairSync("ed25519");
    await writeFile(at(`${id}.pem`), pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    return { id, name: `Synthetic ${id}`, disciplines: ["mechanical"], publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }) };
  }));
  const roster = { schema: "local-coordination-trust/v1", reviewers };
  await put("roster.json", roster);
  await put("no-issuer.json", { ...roster, reviewers: reviewers.filter((row) => row.id !== "issuer") });
  const trust = ["--trust", at("roster.json")];
  const call = async (...argv: string[]) => {
    let stdout = "", stderr = "";
    const io: MutinyIo = {
      repoRoot: resolve(__dirname, "../../.."),
      readFile, readFileIfExists: async () => null, writeFile,
      stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; },
    };
    const code = await runMutiny(argv, io);
    return { code, stderr, output: stdout ? JSON.parse(stdout) : null };
  };
  const history = (action: string, path: string, ...args: string[]) => call("handoff", "history", action, path, ...trust, ...args);
  const originalProof = async (pdf: string, p: string, revision: string) => {
    const bytes = await readFile(at(pdf));
    const path = at(`${p}-original-request.json`);
    await put(`${p}-original-request.json`, { projectId: "synthetic-project", modelId: "history-fixture", documentId: "review-pdf",
      revision, discipline: "mechanical", scope: `Selected drawing sheet only at ${revision}`, original: { digest: payloadDigest(bytes), bytes: bytes.length },
      originalFile: pdf });
    const packet = at(`${p}-packet`), review = at(`${p}-report`), author = at(`${p}-author.json`), verifier = at(`${p}-verifier.json`);
    const plan = await call("verification", "prepare", path, "--out", packet);
    expect(plan.code).toBe(0);
    const originalReceipt = String(plan.output.receipt);
    const exact = ["--receipt", originalReceipt, ...trust];
    expect((await call("verification", "author", packet, ...exact, "--signer", "author", "--key", at("author.pem"), "--out", author)).code).toBe(0);
    const reportBytes = Buffer.from(`Synthetic reviewer report for ${revision}`);
    await writeFile(at(`${p}-review.txt`), reportBytes);
    const reportPlan = await call("verification", "report", packet, ...exact, "--author", author, "--reviewer", "reviewer",
      "--report", at(`${p}-review.txt`), "--report-digest", payloadDigest(reportBytes), "--out", review);
    expect(reportPlan.code).toBe(0);
    const reportReceipt = String(reportPlan.output.reportReceipt);
    expect((await call("verification", "verify", packet, ...exact, "--author", author, "--review", review, "--report-receipt", reportReceipt,
      "--signer", "reviewer", "--key", at("reviewer.pem"), "--out", verifier)).code).toBe(0);
    return { packet, review, author, verifier, originalReceipt, reportReceipt };
  };
  const release = async (revision: number) => {
    const rev = `R${revision}`;
    const sheet: Sheet = { id: asElementId("sheet"), kind: "sheet", number: "M-101", title: `Synthetic design ${rev}`, version: revision, authoredRev: {},
      viewIds: [], partition: { level: "L1", zone: "documents", discipline: "general" } };
    const model: ModelState = { modelId: "history-fixture", revision: asRevision(revision), settings: DEFAULT_SETTINGS, connections: [], elements: { sheet } };
    await put("current-model.json", model);
    const source = Buffer.from(`Synthetic drawing source at ${rev}`);
    await writeFile(at("current-source.txt"), source);
    await put("handoff-request.json", { name: `Synthetic release ${rev}`, discipline: "mechanical", model: "current-model.json",
      sheets: ["M-101"], sources: [{ key: "drawing-pin", name: "Synthetic CAD note", revision: rev,
        discipline: "mechanical", classification: "coordination", file: "current-source.txt" }],
      references: [{ key: "drawing-pin", revision: rev, digest: payloadDigest(source), page: 1 }] });
    const packet = await call("handoff", "prepare", at("handoff-request.json"), "--out", at(`${rev}-review`));
    expect(packet.code).toBe(0);
    const packageReceipt = String(packet.output.receipt);
    expect((await call("handoff", "approve", at(`${rev}-review`), "--receipt", packageReceipt, ...trust,
      "--signer", "reviewer", "--key", at("reviewer.pem"), "--out", at(`${rev}-approval.json`))).code).toBe(0);
    const folder = `${rev}-released`;
    const released = await call("handoff", "release", at("handoff-request.json"), "--review", at(`${rev}-review`), "--receipt", packageReceipt,
      ...trust, "--approval", at(`${rev}-approval.json`), "--out", at(folder));
    expect(released.code).toBe(0);
    const original = await originalProof(`${folder}/handoff.pdf`, rev, rev);
    return { revision: rev, source, paths: { handoff: at(folder), packageReceipt, ...original } };
  };
  const scope = (issueName: string, supersedes?: IssuedPackageScope["supersedes"]): IssuedPackageScope => ({
    issueName, series: "synthetic-design", issuer: "issuer",
    distribution: { purpose: "Synthetic internal review record", recipientGroups: ["Project reviewers"] },
    ...(supersedes ? { supersedes } : {}),
  });
  return { at, archive, put, history, call, release, originalProof, trust, scope };
}

it("pins two native issued packages, verifies signers and reopens the older bytes without the current model or source", async () => {
  const f = await fixture();
  const first = await f.release(1);
  const request = f.at("issue.json");
  await f.put("issue.json", { scope: f.scope("Issue one"), ...first.paths });
  const plan = () => f.history("preview", request, "--archive", f.archive);
  const record = (digest: string) => f.history("record", request, "--archive", f.archive, "--receipt", digest, "--key", f.at("issuer.pem"));
  const open = (slot: string, receipt: string) => f.history("open", f.archive, "--slot", slot, "--receipt", receipt);
  const preview = await plan();
  expect(preview).toMatchObject({ code: 0, output: { status: "review_only", index: {
    slot: "0001", approvals: { handoffReviewer: "reviewer", originalAuthor: "author", independentVerifier: "reviewer" },
    modelRevision: 1, sources: [{ key: "drawing-pin", revision: "R1", page: 1 }],
    scope: { issueName: "Issue one", distribution: { recipientGroups: ["Project reviewers"] } },
  } } });
  expect(await readdir(f.archive)).toEqual([]);
  await f.put("issue.json", { scope: { ...f.scope("Issue one"), distribution: { purpose: "Coordination", recipientGroups: ["Project group", "project group"] } }, ...first.paths });
  expect(await plan()).toMatchObject({ code: 1, stderr: expect.stringMatching(/distribution group once/) });
  await f.put("issue.json", { scope: { ...f.scope("Issue one"), distribution: { purpose: "Another purpose", recipientGroups: ["Different group"] } }, ...first.paths });
  expect(await record(preview.output.receipt)).toMatchObject({ code: 1, stderr: expect.stringMatching(/scope.*changed/) });
  expect(await readdir(f.archive)).toEqual([]);
  await f.put("issue.json", { scope: f.scope("Issue one"), ...first.paths });
  expect(await record(preview.output.receipt)).toMatchObject({ code: 0, output: { slot: "0001", distributed: false } });
  expect(await record(preview.output.receipt)).toMatchObject({ code: 1 });
  const oldPdf = await readFile(f.at("history", "0001", "handoff", "handoff.pdf"));
  const oldIndex = await readFile(f.at("history", "0001", "index.json"));
  expect(oldPdf).toEqual(await readFile(f.at("R1-released", "handoff.pdf")));
  expect(oldPdf).toEqual(await readFile(f.at("history", "0001", "verification", "packet", "original.bin")));

  const next = await f.release(2);
  await f.put("issue.json", { scope: f.scope("Issue two", { slot: "0001", receipt: `sha256:${"f".repeat(64)}` }), ...next.paths });
  expect(await plan()).toMatchObject({ code: 1, stderr: expect.stringMatching(/exact highest slot/) });
  await f.put("issue.json", { scope: f.scope("Issue two", { slot: "0001", receipt: preview.output.receipt }), ...next.paths,
    packet: first.paths.packet, originalReceipt: first.paths.originalReceipt, author: first.paths.author, review: first.paths.review,
    verifier: first.paths.verifier, reportReceipt: first.paths.reportReceipt });
  expect(await plan()).toMatchObject({ code: 1, stderr: expect.stringMatching(/exact handoff PDF/) });
  await f.put("issue.json", { scope: f.scope("Issue two", { slot: "0001", receipt: preview.output.receipt }), ...next.paths });
  const successor = await plan();
  expect(successor).toMatchObject({ code: 0, output: { status: "review_only", index: { slot: "0002", modelRevision: 2 } } });
  const writes = await Promise.all([record(successor.output.receipt), record(successor.output.receipt)]);
  expect(writes.map(({ code }) => code).sort()).toEqual([0, 1]);
  expect((await readFile(f.at("history", "0001", "index.json")))).toEqual(oldIndex);
  expect((await readFile(f.at("history", "0001", "handoff", "handoff.pdf")))).toEqual(oldPdf);
  expect(await readdir(f.archive)).toEqual(["0001", "0002"]);

  await writeFile(f.at("current-model.json"), "not a model");
  await writeFile(f.at("current-source.txt"), "not the cited source");
  expect(await open("0001", preview.output.receipt)).toMatchObject({ code: 0, output: { status: "archived_issue_verified",
    index: { original: { revision: "R1" }, sources: [{ digest: payloadDigest(first.source) }], approvals: { originalScope: "Selected drawing sheet only at R1" } },
    supersededBy: { slot: "0002", receipt: successor.output.receipt }, successorCheck: "signed_successor",
  } });
  expect(await open("0002", successor.output.receipt)).toMatchObject({ code: 0, output: { index: { original: { revision: "R2" } }, supersededBy: null } });
  expect(await f.history("list", f.archive)).toMatchObject({ code: 0, output: { status: "index_signatures_checked",
    issues: [{ slot: "0001", supersededBy: { slot: "0002" } }, { slot: "0002", supersededBy: null }],
  } });
  expect(await f.call("handoff", "history", "open", f.archive, "--trust", f.at("no-issuer.json"), "--slot", "0001", "--receipt", preview.output.receipt))
    .toMatchObject({ code: 1, stderr: expect.stringMatching(/issuer/) });
  expect(await open("0002", preview.output.receipt)).toMatchObject({ code: 1, stderr: expect.stringMatching(/selected issue index/) });
  expect(await open("../0001", preview.output.receipt)).toMatchObject({ code: 1, stderr: expect.stringMatching(/four-digit issue slot/) });
  // Only a member of the requested issue can invalidate that issue's exact bytes.
  const nextPage = await readFile(f.at("history", "0002", "handoff", "page-1.pdf"));
  await writeFile(f.at("history", "0002", "handoff", "page-1.pdf"), oldPdf);
  expect(await open("0002", successor.output.receipt)).toMatchObject({ code: 1, stderr: expect.stringMatching(/doesn't match|no longer matches/) });
  expect(await open("0001", preview.output.receipt)).toMatchObject({ code: 0 });
  // The externally retained receipt detects edits to the archived scope itself.
  const index = JSON.parse(oldIndex.toString("utf8"));
  index.scope.distribution.recipientGroups = ["Changed recipients"];
  const changed = canonicalBytes(index);
  await writeFile(f.at("history", "0001", "index.json"), changed);
  expect(await open("0001", preview.output.receipt)).toMatchObject({ code: 1, stderr: expect.stringMatching(/selected issue index/) });
  expect(await open("0001", payloadDigest(changed))).toMatchObject({ code: 1, stderr: expect.stringMatching(/does not verify for this issuer/) });
  await writeFile(f.at("history", "0001", "index.json"), oldIndex);
  await writeFile(f.at("history", "0002", "handoff", "page-1.pdf"), nextPage);
  expect((await PDFDocument.load(oldPdf)).getPageCount()).toBe(1);
}, 60_000);
