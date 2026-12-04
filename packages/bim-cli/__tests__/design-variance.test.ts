/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asElementId, asRevision, DEFAULT_SETTINGS, payloadDigest, type DeterminationElement, type ModelState, type Question } from "@permitzip/bim-kernel";
import { runCoordinationHandoff } from "../src/coordination-handoff";

const rows = [
  ["clearance", 1000, "mm"], ["access", 800, "mm"], ["obsolete", "required"], ["missing_detail", true], ["units", 1000, "W"],
] as const;
const final = [
  ["clearance", 1100, "mm"], ["access", 0.8, "m"], ["sleeve", "required"], ["units", 1000, "VA"],
] as const;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "design-variance-"));
  const at = (name: string) => join(root, name);
  const put = async (name: string, value: unknown) => writeFile(at(name), JSON.stringify(value));
  const read = async (name: string) => JSON.parse(await readFile(at(name), "utf8"));
  const call = async (...args: string[]) => {
    let output = "", error = "";
    const exit = await runCoordinationHandoff(args, { stdout: (s) => { output += s; }, stderr: (s) => { error += s; } });
    return { exit, error, data: output ? JSON.parse(output) : null };
  };
  const det = (phase: string, key: string, value: string | number | boolean, unit?: string): DeterminationElement => ({
    id: asElementId(`${phase}-${key}`), kind: "determination", version: 1, authoredRev: {},
    determination: { subject: { kind: "model" }, key, value, unit, inputs: [], reasoning: "Synthetic evidence", confidence: "high",
      status: "recorded", decidedBy: "Fixture reviewer", privateNote: "This private mock note does not belong in a release." },
  });
  const question: Question = { id: asElementId("design-question"), kind: "question", type: "question", version: 1, authoredRev: {},
    text: "Which design assumptions changed?", number: "Q-20", status: "answered", askOf: "Design coordinator", anchor: { elementIds: [] } };
  const source = async (key: string, revision: string, bytes: string) => {
    const file = `${key}.txt`;
    await writeFile(at(file), bytes);
    return { declaration: { key, revision, classification: "coordination", discipline: "mechanical", name: key, file },
      ref: { key, revision, digest: payloadDigest(Buffer.from(bytes)), page: 1 }, original: bytes };
  };
  const basis = await source("basis", "F1", "Synthetic feasibility notes");
  const detail = await source("detail", "D1", "Synthetic detailed notes: obsolete removed");
  const drawing = await source("out-drawing", "A2", "Synthetic downstream drawing");
  for (const [phase, rev, evidence, selection] of [
    ["feasibility", 4, basis, rows], ["detailed", 9, detail, final],
  ] as const) {
    const determinations = selection.map(([key, value, unit]) => det(phase, key, value, unit));
    const model: ModelState = { modelId: "design-20", revision: asRevision(rev), settings: DEFAULT_SETTINGS, connections: [],
      elements: Object.fromEntries([question, ...determinations].map((e) => [e.id, e])) };
    await put(`${phase}.model.json`, model);
    await put(`${phase}.json`, { model: `${phase}.model.json`, sources: [evidence.declaration], rounds: [{ id: phase, questionId: question.id,
      evidence: [{ stage: phase === "detailed" ? "revised_drawing" : "filing", ref: evidence.ref }],
      decisions: determinations.map(({ id }) => ({ determinationId: id, source: evidence.ref,
        ...(phase === "feasibility" ? { signature: `${id}.signature.json` } : {}) })) }] });
  }
  const publicKeys = await Promise.all(["mechanical", "architecture"].map(async (id) => {
    const pair = generateKeyPairSync("ed25519");
    await writeFile(at(`${id}.pem`), pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    return { id, name: `Synthetic ${id} reviewer`, disciplines: [id], publicKeyPem: pair.publicKey.export({ type: "spki", format: "pem" }) };
  }));
  await put("roster.json", { schema: "local-coordination-trust/v1", reviewers: publicKeys });
  const trust = ["--trust", at("roster.json")];
  for (const [key] of rows) {
    const id = `feasibility-${key}`;
    const payload = await call("decision-payload", at("feasibility.json"), "--round", "feasibility", "--decision", id, "--out", at(`${id}.payload.json`));
    expect(payload).toMatchObject({ exit: 0, data: { status: "review" } });
    expect(await call("sign-decision", at(`${id}.payload.json`), "--receipt", payload.data.receipt, ...trust, "--signer", "mechanical",
      "--key", at("mechanical.pem"), "--out", at(`${id}.signature.json`))).toMatchObject({ exit: 0 });
  }
  const fact = (key: string) => ({ subjectKind: "model", subjectId: null, key });
  const request = { feasibility: "feasibility.json", detailed: "detailed.json", discipline: "mechanical", sources: [detail.declaration, drawing.declaration],
    reviewed: [
      { fact: fact("clearance"), affected: [{ kind: "drawing", ref: drawing.ref }] },
      { fact: fact("obsolete"), affected: [{ kind: "drawing", ref: drawing.ref }], deletion: detail.ref },
    ] };
  await put("variance.json", request);
  const variance = (action: string, flags: string[]) => call(`variance-${action}`, at("variance.json"), ...trust, ...flags);
  return { at, call, put, read, request, variance, drawing, detail };
}

it("reports each fact state with native IDs and records an authorized exact approval without altering either model or baseline", async () => {
  const f = await fixture();
  const snapshots = ["feasibility.model.json", "detailed.model.json", "feasibility.json", "feasibility-clearance.signature.json", "basis.txt"];
  const before = await Promise.all(snapshots.map((name) => readFile(f.at(name))));
  const preview = await f.variance("preview", ["--out", f.at("register.json")]);
  expect(preview).toMatchObject({ exit: 0, data: { status: "variance_review_saved", rows: 6 } });
  const register = await f.read("register.json");
  const states = Object.fromEntries(register.rows.map((r: { fact: { key: string } }) => [r.fact.key, r]));
  expect(states).toMatchObject({
    clearance: { state: "changed", feasibility: [{ determinationId: "feasibility-clearance", value: 1000, signature: "valid" }],
      detailed: [{ determinationId: "detailed-clearance", value: 1100 }], affected: [{ kind: "drawing", ref: f.drawing.ref }] },
    access: { state: "unchanged" }, obsolete: { state: "deleted", deletion: f.detail.ref }, sleeve: { state: "added" },
    units: { state: "unresolved", reason: "incompatible_units" }, missing_detail: { state: "unresolved", reason: "missing_detail" },
  });
  expect(JSON.stringify(register)).not.toContain("private mock");
  const prep = (rowId: string) => f.variance("payload", ["--receipt", register.digest, "--row", rowId,
    "--reason", "Verify access in the coordinated synthetic detail.", "--out", f.at("review.json")]);
  expect(await prep(states.missing_detail.id)).toMatchObject({ exit: 1, error: expect.stringMatching(/resolved deviation/) });
  const reviewed = await prep(states.clearance.id);
  expect(reviewed).toMatchObject({ exit: 0, data: { status: "deviation_review_saved" } });
  const review = ["--receipt", reviewed.data.receipt, "--review", f.at("review.json")];
  const sign = (person: string) => f.variance("sign", [...review, "--signer", person, "--key", f.at(`${person}.pem`), "--out", f.at("deviation.sig.json")]);
  expect(await sign("architecture")).toMatchObject({ exit: 1, error: expect.stringMatching(/not authorized/) });
  expect(await sign("mechanical")).toMatchObject({ exit: 0, data: { status: "variance_signed_locally" } });
  const verify = () => f.variance("verify", [...review, "--approval", f.at("deviation.sig.json"), "--out", f.at("approval.receipt.json")]);
  await writeFile(f.at(f.drawing.declaration.file), "A newer drawing is not the reviewed drawing");
  expect(await verify()).toMatchObject({ exit: 1, error: expect.stringMatching(/no longer matches its pinned bytes/) });
  await writeFile(f.at(f.drawing.declaration.file), f.drawing.original);
  expect(await verify()).toMatchObject({ exit: 0, data: { status: "variance_approval_verified", approval: {
    baselineDigest: register.feasibility.digest, registerDigest: register.digest, rowId: states.clearance.id,
    approvalDigest: reviewed.data.receipt, signer: { kind: "person", subject: "mechanical" },
  } } });
  expect(await f.read("approval.receipt.json")).toMatchObject({
    disposition: { decision: "approve_deviation", rowId: states.clearance.id }, signature: { alg: "ed25519" },
  });
  expect(await Promise.all(snapshots.map((name) => readFile(f.at(name))))).toEqual(before);
});

it("does not mistake an unsigned feasibility source or unrelated deletion note for an approval basis", async () => {
  const f = await fixture();
  const baseline = await f.read("feasibility.json");
  delete baseline.rounds[0].decisions[0].signature;
  await f.put("feasibility.json", baseline);
  expect(await f.variance("preview", ["--out", f.at("unsigned.json")])).toMatchObject({ exit: 0 });
  const unsigned = await f.read("unsigned.json");
  const change = unsigned.rows.find((row: { state: string }) => row.state === "changed");
  expect(await f.variance("payload", ["--receipt", unsigned.digest, "--row", change.id,
    "--reason", "Still waiting on provenance", "--out", f.at("review.json")])).toMatchObject({ exit: 1, error: expect.stringMatching(/verify every recorded feasibility/) });
  await f.put("variance.json", { ...f.request, reviewed: [{ ...f.request.reviewed[1], deletion: f.drawing.ref }] });
  expect(await f.variance("preview", ["--out", f.at("unrelated.json")])).toMatchObject({ exit: 1, error: expect.stringMatching(/cite the exact revised drawing/) });
});

it("retains competing detailed claims instead of choosing one, including when a deletion was also declared", async () => {
  const f = await fixture();
  const model = await f.read("detailed.model.json");
  const extra = "detailed-clearance-other";
  const original = model.elements["detailed-clearance"];
  model.elements[extra] = { ...original, id: extra, determination: { ...original.determination, value: 1200 } };
  await f.put("detailed.model.json", model);
  const request = await f.read("detailed.json");
  request.rounds[0].decisions.push({ determinationId: extra, source: f.detail.ref });
  await f.put("detailed.json", request);
  expect(await f.variance("preview", ["--out", f.at("conflict.json")])).toMatchObject({ exit: 0 });
  const register = await f.read("conflict.json");
  const clearance = (row: { fact: { key: string } }) => row.fact.key === "clearance";
  expect(register.rows.find(clearance)).toMatchObject({ state: "unresolved", reason: "conflicting_values",
    detailed: [{ value: 1100 }, { value: 1200 }] });
  await f.put("variance.json", { ...f.request, reviewed: [{ ...f.request.reviewed[0], deletion: f.detail.ref }] });
  expect(await f.variance("preview", ["--out", f.at("conflicting-deletion.json")])).toMatchObject({ exit: 0 });
  expect((await f.read("conflicting-deletion.json")).rows.find(clearance)).toMatchObject({ state: "unresolved", reason: "conflicting_deletion" });
});
