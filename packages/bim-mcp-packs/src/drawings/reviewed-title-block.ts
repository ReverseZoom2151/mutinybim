// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalBytes, CONTENT_DIGEST_RE, parseDigest, payloadDigest, reviewedTitleProfileSchema, reviewTitleBlockFields, titleReviewFields, type TitleFieldObservation } from "@permitzip/bim-kernel";
import { z } from "zod";
import { loadPdfjs, type PdfTextItemLike } from "../support/cut-sheet/pdfjs";

const fraction = z.number().min(0).max(1);
const box = z.object({ left: fraction, top: fraction, right: fraction, bottom: fraction }).strict().refine(
  (b) => b.left < b.right && b.top < b.bottom, "Select a nonempty value cell.",
);
const digest = z.string().regex(CONTENT_DIGEST_RE);
const archivalDigest = (bytes: Uint8Array): string => `sha512:${createHash("sha512").update(bytes).digest("hex")}`;

function exactDigest(bytes: Uint8Array, value: string): boolean {
  const parsed = CONTENT_DIGEST_RE.test(value) ? parseDigest(value) : null;
  return parsed !== null && createHash(parsed.alg).update(bytes).digest("hex") === parsed.hex;
}
const opaqueId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/);
const words = (max: number) => z.string().trim().min(1).max(max).refine((value) => !/\p{Cc}/u.test(value), "Use one printable field value.");
const receivedFields = [...titleReviewFields, "sheet_revision"] as const;
export const receivedTitleBlockReviewSchema = z.object({
  profile: reviewedTitleProfileSchema,
  discipline: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
  pdf: z.object({ id: opaqueId, origin: z.enum(["received_pdf", "stamped_pdf"]), digest, page: z.number().int().min(1).max(256) }).strict(),
  regions: z.array(z.object({ field: z.enum(receivedFields), region: box }).strict()).max(receivedFields.length),
  /** Declaration from the selected sheet revision's reviewed metadata source, never inferred from a stamp. */
  revision: z.object({ sheetId: opaqueId, text: words(80), sourceDigest: digest }).strict().optional(),
  /** Local operator decision about one exact, observed blank `checked_by` cell. Not a signing or issue authority. */
  verifierOmission: z.object({ scopeDigest: digest, decisionRef: opaqueId, reason: words(180) }).strict().optional(),
}).strict().superRefine(({ regions, revision, verifierOmission }, ctx) => {
  if ((!revision && verifierOmission) || (!revision && regions.some((row) => row.field === "sheet_revision"))) {
    ctx.addIssue({ code: "custom", message: "Name the reviewed sheet revision and metadata source before checking a revision cell or claiming a verifier omission." });
  }
  for (const [i, a] of regions.entries()) for (const b of regions.slice(i + 1)) {
    if (a.field === b.field || (a.region.left < b.region.right && a.region.right > b.region.left &&
        a.region.top < b.region.bottom && a.region.bottom > b.region.top)) {
      ctx.addIssue({ code: "custom", message: "Give each field a distinct, non-overlapping value cell." });
    }
  }
});
export type ReceivedTitleBlockReview = z.infer<typeof receivedTitleBlockReviewSchema>;
type ReceivedField = typeof receivedFields[number];
export const MAX_TITLE_BLOCK_PDF_BYTES = 20 * 1024 * 1024;

function isPlaced(item: unknown): item is PdfTextItemLike {
  if (typeof item !== "object" || item === null) return false;
  const transform: unknown = Reflect.get(item, "transform");
  return typeof Reflect.get(item, "str") === "string" && Array.isArray(transform) && Number.isFinite(transform[4]) && Number.isFinite(transform[5]);
}

/** Compare selectable value cells on exact original PDF bytes. Never renders, changes or authenticates this PDF. */
export async function inspectReceivedTitleBlock(input: ReceivedTitleBlockReview, original: Uint8Array) {
  const request = receivedTitleBlockReviewSchema.parse(input);
  if (!original.length || original.length > MAX_TITLE_BLOCK_PDF_BYTES) throw new Error("Select the original readable PDF under 20 MB.");
  const saved = new Uint8Array(original);
  if (new TextDecoder().decode(saved.subarray(0, 5)) !== "%PDF-") {
    throw new Error("Select the original readable PDF under 20 MB.");
  }
  if (!exactDigest(saved, request.pdf.digest)) throw new Error("The original PDF bytes no longer match their reviewed digest.");
  const { getDocument } = await loadPdfjs();
  const task = getDocument({ data: saved, useSystemFonts: true, isEvalSupported: false });
  try {
    const pdf = await task.promise;
    if (request.pdf.page > pdf.numPages) throw new Error("The exact PDF doesn't contain the selected page.");
    const page = await pdf.getPage(request.pdf.page);
    const viewport = page.getViewport({ scale: 1 });
    const text = await page.getTextContent();
    if (text.items.length > 30_000) throw new Error("The selected page has too much text to review.");
    const placed = text.items.filter(isPlaced).flatMap((t) => {
      const [x, y] = viewport.convertToViewportPoint(t.transform[4]!, t.transform[5]!);
      const value = t.str.trim();
      return value ? [{ text: value, x: x / viewport.width, y: y / viewport.height }] : [];
    });
    if (!placed.length) throw new Error("The selected page contains no selectable text. Review it manually without changing the original.");
    const observations: { field: ReceivedField; text: string }[] = request.regions.map(({ field, region }) => ({
      field, text: placed.filter(({ x, y }) => x >= region.left && x < region.right && y >= region.top && y < region.bottom)
        .sort((a, b) => a.y - b.y || a.x - b.x).map(({ text }) => text).join(" "),
    }));
    const titleFields = observations.filter((row): row is TitleFieldObservation => row.field !== "sheet_revision");
    const done = reviewTitleBlockFields(request.profile, request.discipline, titleFields);
    // The receipt pins the selected profile, local observations and value cells but needn't repeat names.
    const receiptDigest = request.revision ? archivalDigest : payloadDigest;
    const expectedDigest = receiptDigest(canonicalBytes(request.profile));
    const observationDigest = receiptDigest(canonicalBytes(observations));
    const scope = request.revision ? checkRevisionReview(request, expectedDigest, observations, done) : undefined;
    const result = { schema: "title-block-review/v1" as const, original: request.pdf, expectedDigest, observationDigest,
      regionSelection: request.regions, signatureEvidence: "text_only_not_verified" as const, ...done, ...scope };
    return { ...result, digest: receiptDigest(canonicalBytes(result)) };
  } finally { await task.destroy?.().catch(() => undefined); }
}

const compareText = (value: string): string => value.normalize("NFC").trim().replace(/\s+/gu, " ").toUpperCase();

function checkRevisionReview(request: ReceivedTitleBlockReview, profileDigest: string, observations: readonly { field: ReceivedField; text: string }[], done: ReturnType<typeof reviewTitleBlockFields>) {
  const expected = request.revision!;
  const text = observations.find(({ field }) => field === "sheet_revision")?.text;
  const revisionStanding = request.profile.source.digest !== expected.sourceDigest ? "source_changed"
    : !text?.trim() ? "unobserved"
      : compareText(text) === compareText(expected.text) ? "match" : "mismatch";
  const scope = canonicalBytes({ schema: "title-block-review-scope/v1", pdf: request.pdf,
    discipline: request.discipline, revision: expected, profileDigest,
    regions: [...request.regions].sort((a, b) => a.field < b.field ? -1 : a.field > b.field ? 1 : 0),
  });
  const scopeDigest = archivalDigest(scope);
  const omission = request.verifierOmission;
  const verifier = done.fields.find(({ field }) => field === "checked_by");
  const observed = observations.find(({ field }) => field === "checked_by");
  const omissionStanding = !omission ? null
    : revisionStanding !== "match" || !exactDigest(scope, omission.scopeDigest) ? "stale"
      : !observed ? "unobserved"
        : verifier?.status === "required_blank" && observed.text.trim() === "" ? "applied" : "not_an_observed_required_blank";
  const fields = omission && omissionStanding === "applied"
    ? done.fields.map((field) => field.field === "checked_by" ? { ...field, status: "exception_blank" as const, reason: omission.reason } : field)
    : done.fields;
  const matches = revisionStanding === "match" && (!omission || omissionStanding === "applied") &&
    fields.every(({ status }) => status === "match" || status === "required_text_present" || status === "exception_blank");
  return {
    status: done.status === "unresolved_assignment" ? done.status : matches ? "matches_reviewed_fields" as const : "needs_review" as const,
    fields, revision: { sheetId: expected.sheetId, standing: revisionStanding }, scopeDigest,
    ...(omission ? { verifierOmission: { decisionRef: omission.decisionRef, standing: omissionStanding } } : {}),
  };
}
