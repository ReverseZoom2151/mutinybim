// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, payloadDigest, utf8Bytes } from "../authorship/canonical";

const sha = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const line = (max: number) => z.string().trim().min(1).max(max).refine((s) => !/\p{Cc}/u.test(s), "Use one printable line.");
const pdfName = z.string().regex(/^(?:handoff|page-[1-9]\d{0,2})\.pdf$/);
export const transmittalSelectionSchema = z.object({
  recipient: z.object({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/), name: line(120), discipline: line(64) }).strict(),
  purpose: z.enum(["review", "reference"]),
  attachments: z.array(pdfName).min(1).max(256),
}).strict().superRefine(({ attachments }, ctx) => {
  if (new Set(attachments).size !== attachments.length || (attachments.includes("handoff.pdf") && attachments.length !== 1)) {
    ctx.addIssue({ code: "custom", message: "Select the whole authorized handoff or distinct individual pages, not both." });
  }
});
const sourceSchema = z.object({
  handoffReceipt: sha,
  handoffApprovalDigest: sha,
  discipline: line(64),
  attachments: z.array(z.object({ name: pdfName, bytes: z.number().int().positive(), digest: sha }).strict()).min(1).max(257),
}).strict();
export type TransmittalSelection = z.infer<typeof transmittalSelectionSchema>;
export type TransmittalSourcePins = z.infer<typeof sourceSchema>;

/** Plans from supplied pins only. The caller must separately authenticate the handoff and original bytes. */
export function transmittalScope(source: TransmittalSourcePins, request: TransmittalSelection) {
  const basis = sourceSchema.parse(source), selection = transmittalSelectionSchema.parse(request);
  if (basis.discipline !== selection.recipient.discipline) throw new Error("Select a recipient in the approved handoff discipline.");
  const byName = new Map(basis.attachments.map((entry) => [entry.name, entry]));
  if (byName.size !== basis.attachments.length) throw new Error("An authorized handoff cannot repeat an attachment.");
  const attachments = selection.attachments.map((name) => {
    const file = byName.get(name);
    if (!file) throw new Error("A selected attachment is not in this exact handoff.");
    return { name: file.name, digest: file.digest, bytes: file.bytes };
  });
  const note = [
    "LOCAL TRANSMITTAL DRAFT — NOT SENT",
    "",
    `Recipient: ${selection.recipient.name} (${selection.recipient.discipline}, ${selection.recipient.id})`,
    `Purpose: For ${selection.purpose}`,
    `Source handoff receipt: ${basis.handoffReceipt}`,
    "",
    "Exact selected attachments:",
    ...attachments.map(({ name, bytes, digest }) => `- ${name} (${bytes} bytes, ${digest})`),
    "",
    "Local draft only. Use your normal recipient and release checks before sending anything.",
    "",
  ].join("\n");
  const manifest = {
    schema: "transmittal-draft/v1" as const, circulation: "local_unsent_draft" as const,
    source: { handoffReceipt: basis.handoffReceipt, handoffApprovalDigest: basis.handoffApprovalDigest, discipline: basis.discipline },
    recipient: selection.recipient, purpose: selection.purpose, attachments,
    deliveryNote: { name: "delivery-note.txt" as const, bytes: utf8Bytes(note).byteLength, digest: payloadDigest(utf8Bytes(note)) },
  };
  return { manifest, note, digest: payloadDigest(canonicalBytes(manifest)) };
}

/** Approval of one exact draft, not a permission grant, delivery or publication. */
export const transmittalApprovalBytes = (draft: ReturnType<typeof transmittalScope>): Uint8Array =>
  canonicalBytes({ kind: "approve-local-transmittal/v1", manifestDigest: draft.digest, discipline: draft.manifest.source.discipline });
