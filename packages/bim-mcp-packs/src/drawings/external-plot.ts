// SPDX-License-Identifier: Apache-2.0
import { assessExternalPlot, canonicalBytes, externalPlotBatchExpectationSchema, externalPlotExpectationSchema, MAX_EXTERNAL_PLOT_BATCH_PAGES, payloadDigest,
  type ExternalPlotEvidence, type ExternalPlotExpectation, type PlotPointMm } from "@permitzip/bim-kernel";
import { pdfPointsToMm, readReceivedMediaBoxes } from "@permitzip/bim-sheets";
import { loadPdfjs, type PdfDocumentLike, type PdfTextItemLike } from "../support/cut-sheet/pdfjs";

export const MAX_EXTERNAL_PLOT_BYTES = 25 * 1024 * 1024;
const MAX_PAGE_TEXT_ITEMS = 30_000;

function isPlacedText(item: unknown): item is PdfTextItemLike {
  if (typeof item !== "object" || item === null) return false;
  const transform: unknown = Reflect.get(item, "transform");
  return typeof Reflect.get(item, "str") === "string" && Array.isArray(transform) && Number.isFinite(transform[4]) && Number.isFinite(transform[5]);
}

const norm = (text: string): string => text.normalize("NFKC").replace(/\s+/gu, " ").trim();

function hasText(match: string, lines: readonly string[]): boolean {
  const clean = norm(match);
  // Whole phrases only: e.g. A-101 doesn't match A-1010; a revision can be stated as "REV R2".
  return lines.some((line) => ` ${line} `.includes(` ${clean} `));
}

type TextAt = PlotPointMm & { readonly text: string };

function wordsInBlock(items: readonly TextAt[]): string[] {
  const ordered = [...items].sort((a, b) => a.yMm - b.yMm || a.xMm - b.xMm);
  const rows: TextAt[][] = [];
  for (const text of ordered) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0]!.yMm - text.yMm) <= 1) row.push(text);
    else rows.push([text]);
  }
  return [...items.map((item) => item.text), ...rows.map((row) => row.sort((a, b) => a.xMm - b.xMm).map((text) => text.text).join(" "))];
}

function exactSource(original: Uint8Array) {
  if (!original.length || original.length > MAX_EXTERNAL_PLOT_BYTES) throw new Error("Select an author PDF smaller than 25 MB.");
  const saved = new Uint8Array(original);
  if (norm(new TextDecoder().decode(saved.subarray(0, 5))) !== "%PDF-") throw new Error("Choose the original author PDF, not an image or another document.");
  const source = { sha256: payloadDigest(saved).slice(7), bytes: saved.byteLength };
  return { saved, source };
}

type MediaBoxReader = Awaited<ReturnType<typeof readReceivedMediaBoxes>>;
async function withPlotDocument<T>(saved: Uint8Array, read: (doc: PdfDocumentLike, mediaBox: MediaBoxReader) => Promise<T>): Promise<T> {
  const { getDocument } = await loadPdfjs();
  const task = getDocument({ data: new Uint8Array(saved), useSystemFonts: true, isEvalSupported: false });
  try {
    const [doc, mediaBox] = await Promise.all([task.promise, readReceivedMediaBoxes(saved)]);
    return await read(doc, mediaBox);
  } finally {
    await task.destroy?.().catch(() => undefined);
  }
}

async function inspectPage(doc: PdfDocumentLike, mediaBox: MediaBoxReader, expected: ExternalPlotExpectation) {
  if (expected.page > doc.numPages) throw new Error("The selected author PDF does not have that page.");
  const page = await doc.getPage(expected.page);
  const viewport = page.getViewport({ scale: 1 });
  const mediaPaper = mediaBox(expected.page, page.userUnit, page.rotate);
  const visiblePaper = { widthMm: pdfPointsToMm(viewport.width), heightMm: pdfPointsToMm(viewport.height) };
  const content = await page.getTextContent();
  if (content.items.length > MAX_PAGE_TEXT_ITEMS) throw new Error("This PDF page has too much selectable text for one plot receipt.");
  const text = content.items.filter(isPlacedText).flatMap((t): TextAt[] => {
    const content = norm(t.str);
    if (!content) return [];
    const [x, y] = viewport.convertToViewportPoint(t.transform[4]!, t.transform[5]!);
    const xMm = pdfPointsToMm(x), yMm = pdfPointsToMm(y);
    return xMm >= 0 && xMm <= visiblePaper.widthMm && yMm >= 0 && yMm <= visiblePaper.heightMm ? [{ xMm, yMm, text: content }] : [];
  });
  const box = expected.titleBlock.region;
  const block = wordsInBlock(text.filter(({ xMm, yMm }) => xMm >= box.left * visiblePaper.widthMm && xMm <= box.right * visiblePaper.widthMm &&
    yMm >= box.top * visiblePaper.heightMm && yMm <= box.bottom * visiblePaper.heightMm));
  const control = (firstLabel: string, secondLabel: string): ExternalPlotEvidence["scaleAnchors"] => {
    const a = text.filter((t) => t.text === norm(firstLabel)), b = text.filter((t) => t.text === norm(secondLabel));
    return a.length === 1 && b.length === 1 ? [{ xMm: a[0]!.xMm, yMm: a[0]!.yMm }, { xMm: b[0]!.xMm, yMm: b[0]!.yMm }] : null;
  };
  const evidence: ExternalPlotEvidence = {
    page: expected.page, visiblePaper, mediaPaper,
    titleBlock: { number: hasText(expected.titleBlock.numberText, block), title: hasText(expected.titleBlock.titleText, block),
      revision: hasText(expected.titleBlock.revisionText, block) },
    scaleAnchors: control(expected.scale.firstLabel, expected.scale.secondLabel),
    ...(expected.crossScale ? { crossScaleAnchors: control(expected.crossScale.firstLabel, expected.crossScale.secondLabel) } : {}),
  };
  return { number: expected.sheetNumber, expectation: expected, evidence, assessment: assessExternalPlot(expected, evidence) };
}

/** Review the selected page of an original author PDF without rendering a native sheet. */
export async function inspectReceivedPlot(original: Uint8Array, input: ExternalPlotExpectation) {
  const expected = externalPlotExpectationSchema.parse(input);
  const { saved, source } = exactSource(original);
  return withPlotDocument(saved, async (doc, mediaBox) => {
    const receipt = { schema: "external-plot-receipt/v1" as const, renderOrigin: "external_author_pdf" as const,
      source, sourcePages: doc.numPages, ...await inspectPage(doc, mediaBox, expected) };
    return { ...receipt, digest: payloadDigest(canonicalBytes(receipt)) };
  });
}

/** Review every declared page against one retained original. Unlisted pages cannot receive a clean batch receipt. */
export async function inspectReceivedPlotBatch(original: Uint8Array, input: unknown) {
  const expected = externalPlotBatchExpectationSchema.parse(input);
  const { saved, source } = exactSource(original);
  if (`sha256:${source.sha256}` !== expected.sourceSha256) throw new Error("The author PDF no longer matches the retained batch digest. Review the new source first.");
  return withPlotDocument(saved, async (doc, mediaBox) => {
    if (doc.numPages > MAX_EXTERNAL_PLOT_BATCH_PAGES) throw new Error("Review one author PDF with no more than 64 plotted pages per batch.");
    if (expected.pages.some((page) => page.page > doc.numPages)) throw new Error("The author PDF does not contain every declared page.");
    const listed = new Set(expected.pages.map((page) => page.page));
    const unlistedPages = Array.from({ length: doc.numPages }, (_, i) => i + 1).filter((page) => !listed.has(page));
    const pages = [];
    for (const page of [...expected.pages].sort((a, b) => a.page - b.page)) pages.push(await inspectPage(doc, mediaBox, page));
    const failedPages = pages.filter(({ assessment }) => assessment.status === "needs_review").map(({ evidence }) => evidence.page);
    const assessment = { status: failedPages.length || unlistedPages.length ? "needs_review" as const : "matches_selected_controls" as const, failedPages, unlistedPages };
    const receipt = { schema: "external-plot-batch-receipt/v1" as const, renderOrigin: "external_author_pdf" as const,
      source, sourcePages: doc.numPages, pages, assessment };
    return { ...receipt, digest: payloadDigest(canonicalBytes(receipt)) };
  });
}
