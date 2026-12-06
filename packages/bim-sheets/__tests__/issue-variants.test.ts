/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId, asRevision, DEFAULT_SETTINGS, issueVariantSnapshotPin, payloadDigest, projectIssueVariant, type BimElement, type DrawingItem, type IssueVariantSelection,
  type ModelState, type Sheet, type ViewElement, type Viewport, type Wall } from "@permitzip/bim-kernel";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { prepareIssueVariantPair, prepareIssueVariants } from "../src/issue-variants";

const id = asElementId;
const meta = (key: string) => ({ id: id(key), version: 1, authoredRev: {} });
const documents = { level: "project", zone: "documents", discipline: "architecture" } as const;
const geometry = { level: "Level 1", zone: "default", discipline: "architecture" } as const;
const sheet = (key: string, number: string): Sheet => ({ ...meta(key), kind: "sheet", number, title: "Native private title",
  props: { titleBlock: "ansi_b_mutinybim", fields: { project_name: "PRIVATE-NATIVE-TITLE-FIELD" } }, viewIds: key === "source-sheet" ? [id("source-plan")] : [], partition: documents });
const view: ViewElement = { ...meta("source-plan"), kind: "view", name: "Original private view name", viewType: "floor_plan", partition: documents,
  cropMin: { x: 0, y: 0 }, cropMax: { x: 6200, y: 4500 }, props: { level: "Level 1", scale: 48, hiddenElementIds: ["private-wall"] } };
const vp: Viewport = { ...meta("source-viewport"), kind: "viewport", sheetId: id("source-sheet"), viewId: view.id, partition: documents,
  center: { x: 170, y: 142 }, size: { x: 6200 / 48, y: 4500 / 48 }, scale: 48 };
const wall = (key: string, y: number): Wall => ({ ...meta(key), kind: "wall", partition: geometry, wallType: "synthetic",
  height: 3000, thickness: 160, start: { x: 700, y }, end: { x: 5300, y }, values: { internal: "PRIVATE-PARAMETER" } });
const note = (key: string, owner: string, y: number, words: string): DrawingItem => ({ ...meta(key), kind: "drawing_item", shape: "text",
  ownerId: id(owner), partition: documents, points: [{ x: 28, y }], textSize: 5,
  note: { space: "paper", box: { width: 290, height: null, rotation: 0 }, paragraphs: [{ runs: [{ text: words }] }], lineSpacing: 1 } });
function fixture(): ModelState {
  const elements: BimElement[] = [
    { ...meta("L1"), kind: "level", name: "Level 1", elevationMm: 0 },
    sheet("source-sheet", "A-101"), sheet("appendix", "A-901"), view, vp, wall("common-wall", 700), wall("private-wall", 3300),
    note("common-note", "source-sheet", 32, "COMMON SYNTHETIC NOTE"),
    note("private-note", "source-sheet", 45, "OWNER-ONLY SYNTHETIC NOTE"),
    note("appendix-note", "appendix", 32, "SYNTHETIC OWNER APPENDIX"),
  ];
  return { modelId: "source-private-model-id", revision: asRevision(14), settings: DEFAULT_SETTINGS,
    elements: Object.fromEntries(elements.map((row) => [row.id, row])), connections: [] };
}

const selections: readonly [IssueVariantSelection, IssueVariantSelection] = [
  { id: "owner", name: "Owner preview", projectLabel: "Sample building", monochrome: false, sheets: [
    { sheetId: "source-sheet", number: "A-101", title: "Owner plan", views: [{ viewportId: "source-viewport", title: "Plan", wallIds: ["common-wall", "private-wall"] }], noteIds: ["common-note", "private-note"] },
    { sheetId: "appendix", number: "A-901", title: "Owner appendix", views: [], noteIds: ["appendix-note"] },
  ] },
  { id: "submission", name: "Submission preview", projectLabel: "Sample building", monochrome: true, sheets: [
    { sheetId: "source-sheet", number: "A-101", title: "Submission plan", views: [{ viewportId: "source-viewport", title: "Plan", wallIds: ["common-wall"] }], noteIds: ["common-note"] },
  ] },
];

function pageOperators(pdf: PDFDocument, page: number): string {
  const contents = pdf.getPage(page).node.Contents();
  if (contents instanceof PDFArray) return contents.asArray().map((ref) => {
    const raw = pdf.context.lookup(ref);
    if (!(raw instanceof PDFRawStream)) throw new Error("expected page content stream");
    return new TextDecoder().decode(decodePDFRawStream(raw).decode());
  }).join("\n");
  if (!(contents instanceof PDFRawStream)) throw new Error("expected page content stream");
  return new TextDecoder().decode(decodePDFRawStream(contents).decode());
}

it("makes correct exact independent PDF receipts and strips unselected content before rendering", async () => {
  const model = fixture();
  const pin = issueVariantSnapshotPin(model);
  const pair = await prepareIssueVariantPair(model, pin, selections);
  const [owner, submission] = pair.variants;
  expect(pair.internalReceipt.snapshot).toEqual({ digest: pin, revision: 14 });
  expect(pair.internalReceiptDigest).toBe(payloadDigest(pair.internalReceiptBytes));
  expect(pair.internalReceipt.variants).toEqual(pair.variants.map(({ receipt, receiptBytes, pdf }) => ({
    id: receipt.id, projectionDigest: receipt.projectionDigest, receiptDigest: payloadDigest(receiptBytes), pdfDigest: payloadDigest(pdf),
  })));
  expect(submission!.receipt.projectionDigest).not.toBe(owner!.receipt.projectionDigest);
  expect(owner!.receipt.pages.map((p) => p.number)).toEqual(["A-101", "A-901"]);
  expect(submission!.receipt.pages.map((p) => p.number)).toEqual(["A-101"]);
  expect(owner!.receipt.options.monochrome).toBe(false);
  expect(submission!.receipt.options.monochrome).toBe(true);
  expect(submission!.receiptDigest).not.toBe(owner!.receiptDigest);
  const op = await PDFDocument.load(owner!.pdf, { updateMetadata: false });
  const sp = await PDFDocument.load(submission!.pdf, { updateMetadata: false });
  expect(op.getPageCount()).toBe(2);
  expect(sp.getPageCount()).toBe(1);
  expect(sp.getTitle()).toBe("Submission preview");
  expect(sp.getSubject()).toBe("Audience-scoped review");
  expect(sp.getKeywords()).toContain(`projection-sha256:${submission!.receipt.projectionDigest.slice(7)}`);
  expect(sp.getKeywords()).toContain("sheets:A-101");
  expect(sp.getKeywords()).not.toMatch(/A-901|model-revision|snapshot-sha256/);
  expect(sp.catalog.get(PDFName.of("Names"))).toBeUndefined();
  expect(sp.catalog.get(PDFName.of("AcroForm"))).toBeUndefined();
  const receiptText = new TextDecoder().decode(submission!.receiptBytes);
  expect(receiptText).not.toMatch(/PRIVATE|appendix|source-private-model-id|ownerOnly|private-wall|snapshot|Owner preview/);
  expect(receiptText).not.toContain(pin);

  // The actual painted page operators, not a visibility flag or text search in compressed bytes.
  const changed: ModelState = { ...model, revision: asRevision(15), elements: { ...model.elements,
    "private-wall": wall("private-wall", 3900), "private-note": note("private-note", "source-sheet", 45, "ALTERED OWNER-ONLY TEXT"),
    "appendix-note": note("appendix-note", "appendix", 32, "ALTERED SYNTHETIC OWNER APPENDIX") } };
  const changedPin = issueVariantSnapshotPin(changed);
  const changedPair = await prepareIssueVariantPair(changed, changedPin, selections);
  const [changedOwner, changedSubmission] = changedPair.variants;
  expect(changedPair.internalReceipt.snapshot).toEqual({ digest: changedPin, revision: 15 });
  expect(changedPair.internalReceiptDigest).not.toBe(pair.internalReceiptDigest);
  const oc = await PDFDocument.load(changedOwner!.pdf, { updateMetadata: false });
  const sc = await PDFDocument.load(changedSubmission!.pdf, { updateMetadata: false });
  expect(pageOperators(oc, 0)).not.toEqual(pageOperators(op, 0));
  expect(pageOperators(oc, 1)).not.toEqual(pageOperators(op, 1));
  expect(pageOperators(sc, 0)).toEqual(pageOperators(sp, 0));
  expect(changedOwner!.receipt.pdf.digest).not.toBe(owner!.receipt.pdf.digest);
  expect(changedSubmission!.receipt.projectionDigest).toBe(submission!.receipt.projectionDigest);
  // Compare the entire original files, including all streams, resources and metadata.
  expect(changedSubmission!.pdf).toEqual(submission!.pdf);
  expect(changedSubmission!.receiptBytes).toEqual(submission!.receiptBytes);
});

it("refuses a stale snapshot and an unreviewable variant before generating any bytes", async () => {
  const model = fixture();
  const pin = issueVariantSnapshotPin(model);
  await expect(prepareIssueVariants({ ...model, revision: asRevision(15) }, pin, selections)).rejects.toThrow(/no longer matches/);
  const [owner, submission] = selections;
  await expect(prepareIssueVariants(model, pin, [owner, { ...submission, name: owner.name.toUpperCase() }])).rejects.toThrow(/distinct public ids and names/);
  expect(() => projectIssueVariant(model, { ...submission, sheets: [] })).toThrow(/at least one sheet/);
  expect(() => projectIssueVariant(model, { ...submission, sheets: [{ ...submission.sheets[0]!, noteIds: ["appendix-note"] }] })).toThrow(/different source sheet/);
  const linked: ModelState = { ...model, elements: { ...model.elements, [view.id]: { ...view, props: { ...view.props, references: { annex: { visible: true, halftone: false } } } } } };
  await expect(prepareIssueVariants(linked, issueVariantSnapshotPin(linked), [owner, submission])).rejects.toThrow(/templates|links/i);
  const reduced = projectIssueVariant(model, submission);
  expect(Object.values(reduced.pages[0]!.model.elements).filter((el) => el.kind === "wall")).toHaveLength(1);
  expect(JSON.stringify(reduced)).not.toMatch(/OWNER-ONLY|PRIVATE-PARAMETER|original private view|PRIVATE-NATIVE-TITLE-FIELD/i);
});
