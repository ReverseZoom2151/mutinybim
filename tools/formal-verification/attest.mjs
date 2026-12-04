/** Detached signatures authenticate an evidence packet, not its claims. */
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { safeRelativePath } from "./claim-registry.mjs";

const format = "mutinybim-verification-attestation/v1";
const domain = Buffer.from(format + "\0", "utf8");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const text = (value) => typeof value === "string" && value.trim().length > 0;
const sha = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const revision = (value) => typeof value === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

function require(ok, message) {
  if (!ok) throw new Error(message);
}

function requireEd25519(key) {
  require(key.asymmetricKeyType === "ed25519", "An Ed25519 key is required.");
  return key;
}

function keyId(key) {
  return digest(key.export({ type: "spki", format: "der" }));
}

function signedBytes(packet) {
  return Buffer.concat([domain, packet]);
}

async function checkPacket(file, bytes) {
  const packet = JSON.parse(bytes.toString("utf8"));
  require(packet?.format === "mutinybim-verification/v1" && revision(packet.sourceRevision), "Expected a versioned verification packet with a full source revision.");
  require(Array.isArray(packet.checks) && packet.checks.length > 0, "The packet records no checks.");
  const expectedFiles = new Map();
  const checkIds = new Set();
  for (const check of packet.checks) {
    require(Number.isSafeInteger(check?.item) && check.item > 0 && text(check.id), "A check has no stable identity.");
    const identity = `${check.item}:${check.id}`;
    require(!checkIds.has(identity), "A check identity is repeated.");
    checkIds.add(identity);
    require(text(check.tool?.name) && text(check.tool?.version), "Every check must record its tool and version.");
    require(Array.isArray(check.artifacts) && check.artifacts.length > 0, "Every check must record hashed artifacts.");
    const withinCheck = new Set();
    for (const artifact of check.artifacts) {
      require(safeRelativePath(artifact?.path) && sha(artifact?.sha256), "Invalid artifact path or digest.");
      require(!withinCheck.has(artifact.path), "An artifact path is repeated within a check.");
      withinCheck.add(artifact.path);
      const previous = expectedFiles.get(artifact.path);
      require(!previous || previous === artifact.sha256, "Checks disagree on an artifact digest.");
      expectedFiles.set(artifact.path, artifact.sha256);
    }
  }
  const directory = await realpath(dirname(resolve(file)));
  for (const [name, expected] of expectedFiles) {
    const target = await realpath(resolve(directory, ...name.split("/")));
    const rel = relative(directory, target);
    require(rel && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel), "An artifact escapes its packet directory.");
    require(digest(await readFile(target)) === expected, "Artifact digest did not match: " + name);
  }
  return { sourceRevision: packet.sourceRevision, packetSha256: digest(bytes), artifactCount: expectedFiles.size };
}

export async function attestPacket(file, privatePem) {
  const secret = requireEd25519(createPrivateKey(privatePem));
  const bytes = await readFile(file);
  const checked = await checkPacket(file, bytes);
  return { format, algorithm: "Ed25519", keySha256: keyId(createPublicKey(secret)), packetSha256: checked.packetSha256,
    signature: sign(null, signedBytes(bytes), secret).toString("base64url") };
}

export async function verifyAttestation(file, envelope, publicPem) {
  // Trust comes only from the public key given by the reviewer, never the envelope.
  const key = requireEd25519(createPublicKey(publicPem));
  require(envelope?.format === format && envelope.algorithm === "Ed25519", "Unsupported attestation format or algorithm.");
  require(sha(envelope.keySha256) && envelope.keySha256 === keyId(key), "Attestation does not use the reviewer's trusted key.");
  require(sha(envelope.packetSha256) && typeof envelope.signature === "string" && /^[A-Za-z0-9_-]{86}$/.test(envelope.signature), "Malformed attestation digest or signature.");
  const signature = Buffer.from(envelope.signature, "base64url");
  require(signature.length === 64 && signature.toString("base64url") === envelope.signature, "Malformed attestation signature encoding.");
  const bytes = await readFile(file);
  require(digest(bytes) === envelope.packetSha256 && verify(null, signedBytes(bytes), key, signature), "Packet signature or digest did not match.");
  return { ...await checkPacket(file, bytes), keySha256: envelope.keySha256, authenticity: "verified-with-provided-key" };
}

async function main(args) {
  const [action, file, key, envelopeFile] = args;
  require(args.length === 4 && ["sign", "verify"].includes(action),
    "Usage: node attest.mjs <sign|verify> <packet.json> <private-or-public.pem> <attestation.json>");
  const pem = await readFile(key);
  if (action === "sign") {
    const envelope = await attestPacket(file, pem);
    await writeFile(envelopeFile, JSON.stringify(envelope, null, 2) + "\n", { flag: "wx" });
  } else {
    const envelope = JSON.parse(await readFile(envelopeFile, "utf8"));
    console.log(JSON.stringify(await verifyAttestation(file, envelope, pem), null, 2));
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
