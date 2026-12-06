// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { audienceRuleSchema, audienceSchema, canonicalBytes, CONTENT_DIGEST_RE, parseDigest, payloadDigest } from "@permitzip/bim-kernel";
import { drawings } from "@permitzip/bim-mcp-packs";
import { z } from "zod";
import type { MutinyIo } from "./cli";

const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/);
const manifestSchema = z.object({
  schema: z.literal("frozen-discipline-handoff/v1"),
  audience: audienceSchema,
  disciplines: z.array(z.object({
    id,
    reviewedPreflightDigest: digest,
    pdfs: z.array(z.object({ id, sha256: digest }).strict()).min(1).max(24),
  }).strict()).min(2).max(24),
}).strict();
export type FrozenDisciplineHandoff = z.infer<typeof manifestSchema>;

const rulesSchema = z.array(audienceRuleSchema).max(100);
const decode = new TextDecoder("utf-8", { fatal: true });

export class FrozenHandoffError extends Error {}

function readJson<T>(schema: z.ZodType<T>, bytes: Uint8Array, description: string): T {
  try {
    return schema.parse(JSON.parse(decode.decode(bytes)));
  } catch {
    throw new FrozenHandoffError(`The selected ${description} has an unreadable or unsupported shape.`);
  }
}

/**
 * Replay exact audience receipts for several separately reviewed disciplines.
 * The expected manifest hash is supplied by the caller, not taken from the
 * manifest. The PDF inputs are explicit and immutable during this review.
 */
export async function verifyFrozenDisciplineHandoff(
  manifestBytes: Uint8Array,
  approvedManifestDigest: string,
  ruleBytes: Uint8Array,
  readPdf: (id: string) => Promise<Uint8Array | null>,
  providedIds: readonly string[],
) {
  if (!digest.safeParse(approvedManifestDigest).success || payloadDigest(manifestBytes) !== approvedManifestDigest) {
    throw new FrozenHandoffError("The manifest bytes do not match the reviewed handoff digest.");
  }
  const manifest = readJson(manifestSchema, manifestBytes, "handoff manifest");
  const rules = readJson(rulesSchema, ruleBytes, "audience rules file");
  const disciplines = manifest.disciplines.map((row) => row.id.toLowerCase());
  const pdfIds = manifest.disciplines.flatMap((row) => row.pdfs.map((file) => file.id));
  if (new Set(disciplines).size !== disciplines.length || new Set(pdfIds.map((name) => name.toLowerCase())).size !== pdfIds.length) {
    throw new FrozenHandoffError("Discipline and PDF IDs must each be unique in the frozen handoff.");
  }
  const selectedIds = new Set(providedIds);
  if (selectedIds.size !== providedIds.length || selectedIds.size !== pdfIds.length || pdfIds.some((name) => !selectedIds.has(name))) {
    throw new FrozenHandoffError("Supply exactly the PDF IDs in the frozen handoff. No extra or missing files are accepted.");
  }

  const verified = [];
  for (const row of manifest.disciplines) {
    const files = await Promise.all(row.pdfs.map(async ({ id: fileId, sha256 }) => {
      const source = await readPdf(fileId);
      if (!source || payloadDigest(source) !== sha256) throw new FrozenHandoffError(`Discipline "${row.id}" PDF "${fileId}" is missing or differs from the frozen source.`);
      return { id: fileId, kind: "pdf" as const, sha256, bytes: source };
    }));
    const preflight = await drawings.preflightAudiencePackage({ audience: manifest.audience, rules, files });
    if (preflight.status !== "reviewable") {
      const first = preflight.findings[0]!;
      throw new FrozenHandoffError(`Discipline "${row.id}" no longer passes audience review. PDF "${first.artifactId}" has a ${first.code} finding.`);
    }
    if (preflight.digest !== row.reviewedPreflightDigest) {
      throw new FrozenHandoffError(`Discipline "${row.id}" no longer matches its reviewed audience, policy or exact PDF inventory.`);
    }
    verified.push({ id: row.id, reviewedPreflightDigest: preflight.digest, pdfs: row.pdfs });
  }
  const result = {
    schema: "verified-discipline-handoff/v1" as const,
    status: "verified_not_delivered" as const,
    scope: "reviewed_exact_bytes_and_supported_pdf_surfaces" as const,
    manifestDigest: approvedManifestDigest,
    audience: manifest.audience,
    disciplines: verified,
  };
  return { ...result, digest: payloadDigest(canonicalBytes(result)) };
}

export async function reviewHandoffFiles(
  io: Pick<MutinyIo, "readFileIfExists">,
  manifest: string,
  approval: string,
  rules: string,
  supplied: readonly string[],
) {
  const ids = [], paths = new Map<string, string>();
  for (let i = 0; i < supplied.length; i += 2) {
    const fileId = supplied[i]!, path = supplied[i + 1];
    if (!id.safeParse(fileId).success || !path || paths.has(fileId)) throw new FrozenHandoffError("Give each selected PDF as one distinct artifact ID followed by its file.");
    ids.push(fileId);
    paths.set(fileId, path);
  }
  const [manifestBytes, ruleBytes] = await Promise.all([io.readFileIfExists(manifest), io.readFileIfExists(rules)]);
  if (!manifestBytes || !ruleBytes) throw new FrozenHandoffError("The selected handoff manifest or audience rules file is missing.");
  return verifyFrozenDisciplineHandoff(manifestBytes, approval, ruleBytes, (fileId) => io.readFileIfExists(paths.get(fileId)!), ids);
}

const line = (max: number) => z.string().trim().min(1).max(max).refine((value) => !/\p{C}/u.test(value));
const transmittalSchema = z.strictObject({
  schema: z.literal("local-transmittal-selection/v1"),
  recipient: z.strictObject({ id, name: line(120), audience: audienceSchema, disciplines: z.array(id).min(1).max(24) }),
  purpose: z.enum(["review", "reference"]),
  attachments: z.array(id).min(1).max(100),
  reviewUntil: z.iso.datetime(),
});

/** Prepare or replay an unsent local draft. The supplied recipient scope is not a permission grant. */
export async function reviewLocalTransmittal(
  io: Pick<MutinyIo, "readFileIfExists">,
  input: { manifest: string; approval: string; rules: string; files: readonly string[]; selection: string; expected?: string },
  now: number,
) {
  const rawSelection = await io.readFileIfExists(input.selection);
  if (!rawSelection) throw new FrozenHandoffError("The local recipient selection file is missing.");
  if (rawSelection.byteLength > 16 * 1024) throw new FrozenHandoffError("The local recipient selection file is too large.");
  const selection = readJson(transmittalSchema, rawSelection, "recipient selection");
  const until = Date.parse(selection.reviewUntil);
  if (!Number.isFinite(now) || !Number.isFinite(until) || until <= now) {
    throw new FrozenHandoffError("The local transmittal review window has ended. Review the recipient and files again.");
  }
  const previous = input.expected === undefined ? null : parseDigest(input.expected);
  if (input.expected !== undefined && (!CONTENT_DIGEST_RE.test(input.expected) || !previous)) {
    throw new FrozenHandoffError("Supply an exact supported digest for the reviewed transmittal draft.");
  }
  const { recipient, attachments, purpose, reviewUntil } = selection;
  if (new Set(attachments).size !== attachments.length || new Set(recipient.disciplines).size !== recipient.disciplines.length) {
    throw new FrozenHandoffError("Recipient disciplines and selected attachments must each be distinct.");
  }
  const handoff = await reviewHandoffFiles(io, input.manifest, input.approval, input.rules, input.files);
  if (recipient.audience !== handoff.audience || recipient.disciplines.some((id) => !handoff.disciplines.some((row) => row.id === id))) {
    throw new FrozenHandoffError("The recipient's audience or discipline scope does not match this reviewed handoff.");
  }
  const eligible = new Map(handoff.disciplines.filter((row) => recipient.disciplines.includes(row.id)).flatMap((row) =>
    row.pdfs.map(({ id, sha256 }) => [id, { id, discipline: row.id, digest: sha256 }] as const)));
  const selected = attachments.map((id) => {
    const file = eligible.get(id);
    if (!file) throw new FrozenHandoffError("An attachment is outside the selected recipient's handoff scope.");
    return file;
  });
  const body = {
    schema: "local-transmittal-draft/v1" as const, circulation: "local_unsent_draft" as const,
    source: { manifestDigest: handoff.manifestDigest, verificationReceipt: handoff.digest },
    recipient, purpose, reviewUntil, attachments: selected,
    deliveryNote: ["LOCAL TRANSMITTAL DRAFT — NOT SENT", `Recipient ${recipient.name} (${recipient.id})`, `For ${purpose}`,
      "Selected attachments", ...selected.map(({ id, discipline, digest }) => `- ${id} (${discipline}, ${digest})`), ""].join("\n"),
  };
  const algorithm = previous?.alg ?? "sha512";
  const digest = `${algorithm}:${createHash(algorithm).update(canonicalBytes(body)).digest("hex")}`;
  if (input.expected !== undefined && digest !== input.expected) {
    throw new FrozenHandoffError("The recipient, scope, expiry or exact attachments differ from the reviewed draft.");
  }
  return { ...body, digest };
}
