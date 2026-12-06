import { createHash } from "node:crypto";
import { reviewPdfGantt } from "@permitzip/bim-kernel/schedules";
import { PDFDocument } from "pdf-lib";

/** Reopen the two immutable inputs. Review references are not authenticated signatures. */
export async function reviewPdfGanttBytes(pdf: Uint8Array, layout: Uint8Array) {
  if (!pdf.byteLength || pdf.byteLength > 32 * 1024 * 1024) throw new Error("Choose a PDF no larger than 32 MiB.");
  if (layout.byteLength > 1024 * 1024) throw new Error("The Gantt layout exceeds 1 MiB.");
  const review = reviewPdfGantt(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(layout)));
  // The shared layout decoder admits only SHA-256, SHA-384 and SHA-512.
  const algorithm = review.source.digest.split(":")[0]!;
  if (`${algorithm}:${createHash(algorithm).update(pdf).digest("hex")}` !== review.source.digest) {
    throw new Error("The PDF does not have the exact bytes recorded in the layout.");
  }
  if (!Buffer.from(pdf.subarray(0, 5)).equals(Buffer.from("%PDF-"))) throw new Error("The pinned bytes are not a PDF.");
  const parsed = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: true });
  const pageCount = parsed.getPageCount();
  if (pageCount < 1 || pageCount > 10_000) throw new Error("Choose a PDF with between 1 and 10,000 pages.");
  for (const { id, start, endExclusive } of review.rows) {
    if (start.locator.page > pageCount || endExclusive.locator.page > pageCount) throw new Error(`PDF Gantt row ${id} cites a page outside the exact PDF.`);
  }
  return { ...review, verification: {
    checked: "exact_pdf_bytes_and_page_bounds" as const, byteLength: pdf.byteLength, pageCount,
    layoutDigest: `sha512:${createHash("sha512").update(layout).digest("hex")}`,
  } };
}
