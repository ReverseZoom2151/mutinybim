/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { payloadDigest } from "@permitzip/bim-kernel";
import { PDFDocument } from "pdf-lib";
import { runOriginalVerification } from "../src/original-verification";

it("keeps the original and report bytes exact, verifies two separate signatures, and does not apply the archival proof to a superseding original", async () => {
  const root = await mkdtemp(join(tmpdir(), "mutiny-original-proof-"));
  const at = (name: string) => join(root, name);
  const original = await PDFDocument.create();
  original.addPage([180, 90]).drawText("Synthetic exact original design note.", { x: 10, y: 30 });
  const bytes = Buffer.from(await original.save());
  const report = Buffer.from("Synthetic independent check notes. The report alone does not sign anything.");
  await writeFile(at("source.pdf"), bytes);
  await writeFile(at("review-source.txt"), report);
  const put = async (name: string, value: unknown) => writeFile(at(name), JSON.stringify(value));
  const request = { projectId: "demo-project", modelId: "demo-model", documentId: "synthetic-note",
    revision: "R1", discipline: "mechanical", scope: "Scope of the one selected synthetic design note.",
    originalFile: "source.pdf", original: { digest: payloadDigest(bytes), bytes: bytes.length } };
  await put("request.json", request);
  const reviewers = await Promise.all(["author", "verifier", "other-discipline"].map(async (id) => {
    const pair = generateKeyPairSync("ed25519");
    await writeFile(at(`${id}.pem`), pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    return { id, name: `Synthetic ${id}`, disciplines: [id === "other-discipline" ? "architecture" : "mechanical"],
      publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }) };
  }));
  await put("roster.json", { schema: "local-coordination-trust/v1", reviewers });
  const call = async (...argv: string[]) => {
    let output = "", error = "";
    const exit = await runOriginalVerification(argv, { stdout: (s) => { output += s; }, stderr: (s) => { error += s; } });
    return { exit, error, data: output ? JSON.parse(output) : null };
  };

  const packet = at("packet");
  const frozen = await call("prepare", at("request.json"), "--out", packet);
  expect(frozen).toMatchObject({ exit: 0, data: { status: "original_preserved_unsigned" } });
  expect(await readFile(join(packet, "original.bin"))).toEqual(bytes);
  const receipt = frozen.data.receipt as string;
  const scope = [packet, "--receipt", receipt, "--trust", at("roster.json")];
  const sign = (id: string) => ["--signer", id, "--key", at(`${id}.pem`)];
  const authorEvidence = at("author.json");
  expect(await call("author", ...scope, ...sign("other-discipline"), "--out", authorEvidence)).toMatchObject({ exit: 1, error: expect.stringMatching(/not authorized/) });
  expect(await call("author", ...scope, ...sign("author"), "--out", authorEvidence)).toMatchObject({ exit: 0 });
  const withAuthor = [...scope, "--author", authorEvidence];
  expect(await call("inspect", ...withAuthor)).toMatchObject({ exit: 0, data: { status: "author_signed_only", author: "author", appliesTo: "archived_only" } });

  const review = at("review");
  const saveReport = (recipient: string) => call("report", ...withAuthor, "--reviewer", recipient,
    "--report", at("review-source.txt"), "--report-digest", payloadDigest(report), "--out", review);
  expect(await saveReport("author")).toMatchObject({ exit: 1, error: expect.stringMatching(/must be a different person/) });
  await expect(stat(review)).rejects.toMatchObject({ code: "ENOENT" });
  const reported = await saveReport("verifier");
  expect(reported).toMatchObject({ exit: 0, data: { status: "report_recorded_not_signed", receipt } });
  expect(await readFile(join(review, "report.bin"))).toEqual(report);
  const reviewFlags = ["--review", review, "--report-receipt", reported.data.reportReceipt as string];
  expect(await call("inspect", ...withAuthor, ...reviewFlags)).toMatchObject({
    exit: 0, data: { status: "report_recorded_not_signed", selectedVerifier: "verifier" },
  });
  const verification = at("verifier.json");
  expect(await call("verify", ...withAuthor, ...reviewFlags, ...sign("author"), "--out", verification)).toMatchObject({ exit: 1 });
  expect(await call("verify", ...withAuthor, ...reviewFlags, ...sign("verifier"), "--out", verification))
    .toMatchObject({ exit: 0, data: { status: "independent_verifier_signed_locally" } });
  const verifyCurrent = (current: string) => call("inspect", ...withAuthor, ...reviewFlags, "--verifier", verification, "--current", at(current));
  expect(await verifyCurrent("request.json")).toMatchObject({ exit: 0, data: { status: "independently_verified_locally",
    author: "author", verifier: "verifier", appliesTo: "matches_selected_original" } });

  await put("superseding-request.json", { ...request, revision: "R2" });
  expect(await verifyCurrent("superseding-request.json")).toMatchObject({ exit: 1, data: { status: "verified_archived_not_current", appliesTo: "different_selected_original" } });
  const superseding = await call("prepare", at("superseding-request.json"), "--out", at("superseding"));
  expect(await call("inspect", at("superseding"), "--receipt", superseding.data.receipt, "--trust", at("roster.json"), "--author", authorEvidence))
    .toMatchObject({ exit: 1, error: expect.stringMatching(/another original/) });
  await writeFile(join(review, "report.bin"), "New independent check text");
  expect(await verifyCurrent("request.json")).toMatchObject({ exit: 1, error: expect.stringMatching(/does not|no longer matches its pinned bytes/) });
  await writeFile(join(review, "report.bin"), report);
  expect(await readFile(join(packet, "original.bin"))).toEqual(await readFile(at("source.pdf")));
  expect((await readdir(packet)).sort()).toEqual(["original.bin", "original.json"]);
  expect((await readdir(review)).sort()).toEqual(["report.bin", "report.json"]);
});
