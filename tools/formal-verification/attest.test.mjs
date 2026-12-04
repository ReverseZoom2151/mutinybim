import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { attestPacket, verifyAttestation } from "./attest.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const log = "local test result\n";
const asPrivate = (key) => key.export({ type: "pkcs8", format: "pem" });
const asPublic = (key) => key.export({ type: "spki", format: "pem" });

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "mutiny-evidence-signature-"));
  const file = join(root, "packet.json");
  const artifact = join(root, "witness.log");
  t.after(async () => {
    await rm(file, { force: true });
    await rm(artifact, { force: true });
    await rmdir(root);
  });
  const model = {
    format: "mutinybim-verification/v1", sourceRevision: "a".repeat(40),
    sourceFiles: [{ path: "test-fixture.mts", sha256: hash("fixture") }],
    checks: [{ item: 53, id: "local-test", method: "implementation-tested", outcome: "pass", scope: "one synthetic control",
      assumptions: ["test only"], tool: { name: "Node.js", version: "test version" },
      artifacts: [{ path: "witness.log", sha256: hash(log) }] }],
  };
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  await writeFile(artifact, log);
  await writeFile(file, JSON.stringify(model) + "\n");
  return { file, artifact, model, publicPem: asPublic(publicKey), privatePem: asPrivate(privateKey) };
}

test("verify a revision-pinned packet using a separately trusted Ed25519 key", async (t) => {
  const f = await fixture(t);
  const signed = await attestPacket(f.file, f.privatePem);
  assert.deepEqual(await verifyAttestation(f.file, signed, f.publicPem), {
    sourceRevision: f.model.sourceRevision, packetSha256: signed.packetSha256, keySha256: signed.keySha256,
    artifactCount: 1, authenticity: "verified-with-provided-key",
  });
  const wrongKey = asPublic(generateKeyPairSync("ed25519").publicKey);
  await assert.rejects(verifyAttestation(f.file, signed, wrongKey), /trusted key/);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  await assert.rejects(attestPacket(f.file, asPrivate(rsa)), /Ed25519 key/);
});

test("rewriting the unsigned digest cannot make a changed revision, checker, input or claim pass", async (t) => {
  const f = await fixture(t);
  const signed = await attestPacket(f.file, f.privatePem);
  for (const edit of [
    (packet) => { packet.sourceRevision = "b".repeat(40); },
    (packet) => { packet.checks[0].tool.version = "different checker"; },
    (packet) => { packet.sourceFiles[0].sha256 = hash("different input"); },
    (packet) => { packet.checks[0].outcome = "fail"; },
  ]) {
    const changed = structuredClone(f.model);
    edit(changed);
    const modified = JSON.stringify(changed) + "\n";
    await writeFile(f.file, modified);
    await assert.rejects(verifyAttestation(f.file, { ...signed, packetSha256: hash(modified) }, f.publicPem), /signature or digest did not match/);
  }
});

test("a valid signature cannot vouch for a missing or changed output artifact", async (t) => {
  const f = await fixture(t);
  const signed = await attestPacket(f.file, f.privatePem);
  await writeFile(f.artifact, "replacement\n");
  await assert.rejects(verifyAttestation(f.file, signed, f.publicPem), /Artifact digest did not match/);
  await assert.rejects(attestPacket(f.file, f.privatePem), /Artifact digest did not match/);
  await rm(f.artifact);
  await assert.rejects(verifyAttestation(f.file, signed, f.publicPem), /ENOENT/);
});

test("a signer cannot attest out-of-directory artifacts or ambiguous tool records", async (t) => {
  const f = await fixture(t);
  f.model.checks[0].artifacts[0].path = "../witness.log";
  await writeFile(f.file, JSON.stringify(f.model));
  await assert.rejects(attestPacket(f.file, f.privatePem), /Invalid artifact path/);
  f.model.checks[0].artifacts[0].path = "witness.log";
  f.model.checks[0].tool.version = "";
  await writeFile(f.file, JSON.stringify(f.model));
  await assert.rejects(attestPacket(f.file, f.privatePem), /must record its tool and version/);
});
