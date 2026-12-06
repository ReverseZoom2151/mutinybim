/** @jest-environment node */
import { createHash, webcrypto } from "node:crypto";
import {
  asElementId, asRevision, buildCommissioningHandover, canonicalBytes, commissioningApprovalBinding, DEFAULT_SETTINGS,
  prepareCommissioningApproval, reviewCommissioningApproval, type CommissioningPlan, type ModelState, type RunSegment,
} from "../src";

const digest = (data: Uint8Array, algorithm = "sha512") => `${algorithm}:${createHash(algorithm).update(data).digest("hex")}`;
const id = asElementId;
const base = { version: 1, authoredRev: {} } as const;
const run: RunSegment = { ...base, id: id("run"), kind: "run_segment", domain: "duct", systemId: id("supply"), levelId: id("level"),
  start: { x: 0, y: 0, z: 2_500 }, end: { x: 3_000, y: 0, z: 2_500 }, size: { shape: "round", diameter: 250 }, flow: 0, links: {}, branches: [] };
const model: ModelState = { modelId: "native-demo", revision: asRevision(5), settings: DEFAULT_SETTINGS, connections: [], elements: {
  run, supply: { ...base, id: id("supply"), kind: "mep_system", domain: "duct", name: "Supply", systemKind: "supply_air" },
  level: { ...base, id: id("level"), kind: "level", name: "Level 1", elevationMm: 0 },
} };
const plan: CommissioningPlan = { id: "handover-demo", modelId: model.modelId, modelRevision: 5, systems: [{
  id: "system-a", label: "Supply evidence", target: { kind: "routed-system", systemId: "supply", anchorRunIds: ["run"] },
  components: [{ elementId: "run", discipline: "mechanical" }],
  tests: [{ id: "functional", label: "Functional record", discipline: "mechanical", componentIds: ["run"] }],
  manuals: [{ id: "manual", label: "Operating manual", discipline: "mechanical", componentId: "run", purpose: "operate" }],
}] };
const files = {
  installation: Buffer.from("Synthetic installation inspection A"),
  test: Buffer.from("Synthetic declared functional test results"),
  manual: Buffer.from("Synthetic operating manual for installed model A"),
} as const;
const open = (sourceId: string, version: string) => version === "rev-a" ? files[sourceId as keyof typeof files] ?? null : null;
const store = { reopen: async ({ sourceId, version }: { sourceId: string; version: string }) => open(sourceId, version) };
const receipt = { system: "system-a", modelRevision: 5 } as const;
const document = (key: keyof typeof files, date: string) => ({ sourceId: key, version: "rev-a", digest: digest(files[key], key === "manual" ? "sha384" : "sha256"), recordedBy: "observer", date });
const installation = { ...receipt, id: "inspection-receipt", componentId: "run", inspectionRef: "inspection-a", assetTag: "RUN-A",
  componentPin: buildCommissioningHandover(model, plan).systems[0]!.components[0]!.componentPin!,
  source: { ...document("installation", "2026-03-01"), kind: "installation-record" as const } };
const firstPin = buildCommissioningHandover(model, plan, { installations: [installation] }).systems[0]!.components[0]!.currentInstallationPin!;
const testReceipt = { ...receipt, id: "test-receipt", testId: "functional", installations: [installation.id],
  installationPins: [{ id: installation.id, digest: firstPin }], outcome: "pass" as const, methodRef: "test-method",
  source: { ...document("test", "2026-03-03"), kind: "test-report" as const } };
const manual = { ...receipt, id: "manual-receipt", manualId: "manual", installationId: installation.id, installationPin: firstPin,
  source: { ...document("manual", "2026-03-02"), kind: "operating-manual" as const } };
const input = { model, plan, evidence: { installations: [installation], tests: [testReceipt], manuals: [manual] }, asOf: "2026-03-09" };
const issuedOn = "2026-03-04", validThrough = "2026-03-31";

async function approvalProof() {
  const prepared = await prepareCommissioningApproval(input, store);
  const binding = commissioningApprovalBinding(prepared.systems[0]!.basis!, issuedOn, validThrough);
  const payload = canonicalBytes(binding);
  const proof = { systemId: "system-a", issuedOn, validThrough, envelope: {
    v: 1, alg: "ml-dsa-87", provider: "local.test", keyId: "synthetic-review-key",
    signer: { kind: "person", provider: "local.test", subject: "synthetic-reviewer", keyId: "synthetic-review-key" },
    payloadDigest: digest(payload), signature: "A".repeat(6_170), signedAt: "2026-03-04T12:00:00Z",
  } };
  return { proof, payload };
}

test("reopens all exact named source versions and refuses a revised or unavailable source", async () => {
  const reopen = jest.fn(store.reopen);
  const prepared = await prepareCommissioningApproval(input, { reopen });
  expect(prepared.systems[0]).toMatchObject({ standing: "exact_artifacts_ready", artifacts: [
    { sourceId: "installation", standing: "matched" }, { sourceId: "manual", standing: "matched" }, { sourceId: "test", standing: "matched" },
  ] });
  expect(reopen).toHaveBeenCalledTimes(3);
  const unavailable = await prepareCommissioningApproval(input, { reopen: async ({ sourceId, version }) => {
    if (sourceId === "test") return Buffer.from("revised test bytes");
    if (sourceId === "manual") throw new Error("untrusted path or permission details");
    return open(sourceId, version);
  } });
  expect(unavailable.systems[0]).toMatchObject({ standing: "artifacts_unverified", basis: null, artifacts: [
    { standing: "matched" }, { standing: "source_unavailable" }, { standing: "wrong_bytes" },
  ] });
  expect(JSON.stringify(unavailable)).not.toContain("untrusted path");
});

test("a missing or failed requirement, new native member, or future-dated evidence never becomes a signing basis", async () => {
  const gap = await prepareCommissioningApproval({ ...input, evidence: { ...input.evidence, manuals: [] } }, store);
  expect(gap.systems[0]).toMatchObject({ standing: "incomplete_scope_or_requirements", basis: null });
  const fail = await prepareCommissioningApproval({ ...input, evidence: { ...input.evidence, tests: [{ ...testReceipt, outcome: "fail" }] } }, store);
  expect(fail.systems[0]).toMatchObject({ standing: "incomplete_scope_or_requirements", basis: null });
  const future = await prepareCommissioningApproval({ ...input, asOf: "2026-03-02" }, store);
  expect(future.systems[0]).toMatchObject({ standing: "future_evidence", basis: null });
  const added: RunSegment = { ...run, id: id("new-native"), links: { start: { elementId: run.id, port: "end" } } };
  const changed = { ...model, elements: { ...model.elements, run: { ...run, links: { end: { elementId: added.id, port: "start" as const } } }, [added.id]: added } };
  expect((await prepareCommissioningApproval({ ...input, model: changed }, store)).systems[0]).toMatchObject({ standing: "incomplete_scope_or_requirements", basis: null });
});

test("refuses unsupported, wrong payload, expired and revoked proofs without returning authority to accept", async () => {
  const { proof } = await approvalProof();
  const verify = jest.fn(async () => "revoked" as const);
  expect((await reviewCommissioningApproval(input, [], store)).systems[0]?.reviewStanding).toBe("missing_proof");
  expect((await reviewCommissioningApproval(input, [proof], store)).systems[0]?.reviewStanding).toBe("proof_unverifiable");
  expect((await reviewCommissioningApproval(input, [{ ...proof, envelope: { ...proof.envelope, alg: "es256" } }], store, { verify })).systems[0]?.reviewStanding).toBe("unsupported_proof");
  expect((await reviewCommissioningApproval(input, [{ ...proof, validThrough: "2026-03-30" }], store, { verify })).systems[0]?.reviewStanding).toBe("wrong_payload");
  expect((await reviewCommissioningApproval({ ...input, asOf: "2026-04-01" }, [proof], store, { verify })).systems[0]?.reviewStanding).toBe("expired_proof");
  expect(verify).not.toHaveBeenCalled();
  const revoked = await reviewCommissioningApproval(input, [proof], store, { verify });
  expect(revoked).toMatchObject({ standingOnly: true, systems: [{ reviewStanding: "revoked_proof", proofDigest: null }] });
  expect(verify).toHaveBeenCalledTimes(1);
});

const [major, minor] = process.versions.node.split(".").map(Number);
const canExercisePqc = major! > 24 || (major === 24 && minor! >= 7);
(canExercisePqc ? test : test.skip)("independent ML-DSA-87 signature covers the same artifacts and unchanged native basis, not a rescope or tamper", async () => {
  const { proof, payload } = await approvalProof();
  const algorithm = "ML-DSA-87";
  const pair = await webcrypto.subtle.generateKey(algorithm, false, ["sign", "verify"]);
  if (!("privateKey" in pair)) throw new Error("Expected an ephemeral key pair.");
  const signature = new Uint8Array(await webcrypto.subtle.sign(algorithm, pair.privateKey, Uint8Array.from(payload)));
  const signed = { ...proof, envelope: { ...proof.envelope, signature: Buffer.from(signature).toString("base64url") } };
  let permitted = true;
  const authority: NonNullable<Parameters<typeof reviewCommissioningApproval>[3]> = { verify: async (req) => {
    if (!permitted || req.binding.basis.modelId !== model.modelId || req.binding.basis.systemId !== "system-a" ||
      req.envelope.signer.subject !== "synthetic-reviewer") return "revoked";
    return await webcrypto.subtle.verify(algorithm, pair.publicKey, Buffer.from(req.envelope.signature, "base64url"), Uint8Array.from(req.payload)) ? "verified" : "invalid";
  } };
  const accepted = await reviewCommissioningApproval(input, [signed], store, authority);
  expect(accepted.systems[0]).toMatchObject({ reviewStanding: "exact_evidence_review_verified", proofDigest: digest(payload) });
  const harmless = await reviewCommissioningApproval({ ...input, model: { ...model, revision: asRevision(6) }, plan: { ...plan, modelRevision: 6 } }, [signed], store, authority);
  expect(harmless.systems[0]?.reviewStanding).toBe("exact_evidence_review_verified");
  const renamedPlan = { ...plan, systems: [{ ...plan.systems[0]!, label: "Another audience scope" }] };
  expect((await reviewCommissioningApproval({ ...input, plan: renamedPlan }, [signed], store, authority)).systems[0]?.reviewStanding).toBe("wrong_payload");
  signature[0] = signature[0]! ^ 1;
  const wrong = { ...signed, envelope: { ...signed.envelope, signature: Buffer.from(signature).toString("base64url") } };
  expect((await reviewCommissioningApproval(input, [wrong], store, authority)).systems[0]?.reviewStanding).toBe("proof_unverifiable");
  permitted = false;
  expect((await reviewCommissioningApproval(input, [signed], store, authority)).systems[0]?.reviewStanding).toBe("revoked_proof");
});
