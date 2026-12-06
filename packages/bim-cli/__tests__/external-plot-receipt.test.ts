/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PDFDocument, PDFHexString, PDFName, PDFOperator, PDFOperatorNames, StandardFonts } from "pdf-lib";

const expected = {
  page: 1, sheetNumber: "A-124", paper: { widthMm: 841, heightMm: 594 }, paperToleranceMm: 1,
  titleBlock: { region: { left: 0.6, top: 0.7, right: 1, bottom: 1 }, numberText: "A-124",
    titleText: "SYNTHETIC LEVEL PLAN", revisionText: "REV R2" },
  scale: { denominator: 100, modelDistanceMm: 10000, firstLabel: "PLOT CONTROL A", secondLabel: "PLOT CONTROL B", toleranceMm: 0.5 },
};

const pt = (mm: number) => mm * 72 / 25.4;

async function authorPdf(opts: { paper?: number; span?: number; titleOnPaper?: boolean; missing?: boolean; crop?: number } = {}) {
  const scale = opts.paper ?? 1;
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([pt(841 * scale), pt(594 * scale)]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const titleAt = opts.titleOnPaper === false ? 250 : 700 * scale;
  for (const [text, x, y] of [
    ["A-124", titleAt, 95], ["SYNTHETIC LEVEL PLAN", titleAt, 85], ["REV R2", titleAt, 75],
    ["PLOT CONTROL A", 100, 250], [opts.missing ? "NO CONTROL" : "PLOT CONTROL B", 100 + (opts.span ?? 100), 250],
  ] as const) {
    page.drawText(text, { x: pt(x), y: pt(y), size: 12, font });
  }
  if (opts.crop) page.setCropBox(0, 0, pt(841 * opts.crop), pt(594 * opts.crop));
  return pdf.save();
}

it("checks original author bytes and refuses physical A1 shrink, content-only shrink, a cropped page, and unavailable title/scale evidence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mutiny-author-plot-"));
  await mkdir(join(dir, "receipts"));
  const expectation = join(dir, "expectation.json");
  await writeFile(expectation, JSON.stringify(expected));
  async function check(name: string, file: Uint8Array) {
    const pdf = join(dir, `${name}.pdf`), out = join(dir, "receipts", `${name}.json`);
    await writeFile(pdf, file);
    const result = spawnSync(process.execPath, [resolve("packages/bim-cli/bin/mutiny.mjs"),
      "plot-receipt", pdf, "--expect", expectation, "--out", out, "--json"], { encoding: "utf8", timeout: 20_000 });
    expect(result.error).toBeUndefined();
    if (!result.stdout.trim().startsWith("{")) throw new Error(result.stderr || result.stdout || "No plot receipt.");
    const receipt = JSON.parse(result.stdout);
    expect(JSON.parse(await readFile(out, "utf8"))).toEqual(receipt);
    expect(receipt).toMatchObject({ renderOrigin: "external_author_pdf", schema: "external-plot-receipt/v1", number: "A-124",
      source: { bytes: file.length, sha256: createHash("sha256").update(file).digest("hex") }, evidence: { page: 1 } });
    expect(new Uint8Array(await readFile(pdf))).toEqual(file);
    return { exit: result.status, receipt };
  }

  const original = await check("a1", await authorPdf());
  expect(original).toMatchObject({ exit: 0, receipt: { assessment: { status: "matches_selected_controls", issues: [] } } });
  expect(original.receipt.evidence.mediaPaper.widthMm).toBeCloseTo(841, 5);
  expect(original.receipt.assessment.measuredSpanMm).toBeCloseTo(100, 5);

  const smaller = await check("smaller", await authorPdf({ paper: 0.9, span: 90 }));
  expect(smaller).toMatchObject({ exit: 1, receipt: { assessment: { status: "needs_review", issues: ["paper_size", "visible_size", "wrong_scale"] } } });
  const shifted = await check("fit-to-page", await authorPdf({ span: 90 }));
  expect(shifted).toMatchObject({ exit: 1, receipt: { assessment: { status: "needs_review", issues: ["wrong_scale"] } } });
  expect(shifted.receipt.assessment.measuredSpanMm).toBeCloseTo(90, 5);
  expect(shifted.receipt.source.sha256).not.toBe(original.receipt.source.sha256);

  const cropped = await check("cropped", await authorPdf({ crop: 0.95 }));
  expect(cropped.receipt.evidence.mediaPaper.widthMm).toBeCloseTo(841, 5);
  expect(cropped.receipt.assessment.issues).toContain("visible_size");
  expect(cropped.receipt.assessment.issues).not.toContain("paper_size");

  const absent = await check("unobserved", await authorPdf({ titleOnPaper: false, missing: true }));
  expect(absent).toMatchObject({ exit: 1, receipt: { assessment: { status: "needs_review",
    issues: ["title_block", "scale_unobserved"], measuredSpanMm: null } } });
}, 90_000);

it("keeps exact per-page PDF declarations separate from physical plot controls and unsupported CAD-layer coverage", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mutiny-author-plot-declarations-"));
  const file = join(dir, "original.pdf"), manifest = join(dir, "manifest.json");
  const batchOut = join(dir, "batch-receipt.json"), singleOut = join(dir, "single-receipt.json");
  try {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const groupName = "Servicii – coordonare";
    const register = (name: string) => doc.context.register(doc.context.obj({ Type: "OCG", Name: PDFHexString.fromText(name) }));
    const group = register(groupName), similarlyNamed = register(groupName + " 2"), duplicate = register(groupName), unchecked = register("another declaration unrelated to this request");
    doc.catalog.set(PDFName.of("OCProperties"), doc.context.obj({ OCGs: [group, similarlyNamed, duplicate, unchecked], D: { BaseState: "ON" } }));
    const ocmd = doc.context.register(doc.context.obj({ Type: "OCMD", OCGs: [group], P: "AllOn" }));
    const pages = Array.from({ length: 6 }, (_, index) => ({
      ...expected, page: index + 1, sheetNumber: `P-0${index + 1}`,
      titleBlock: { ...expected.titleBlock, numberText: `P-0${index + 1}` },
      pdfDeclarations: { fontNames: [index === 2 ? "Courier" : "Helvetica"], optionalContentGroups: [groupName] },
    }));
    for (const [i, controls] of pages.entries()) {
      const page = doc.addPage([pt(841), pt(594)]);
      for (const [text, x, y] of [
        [controls.sheetNumber, 700, 95], ["SYNTHETIC LEVEL PLAN", 700, 85], ["REV R2", 700, 75],
        ["PLOT CONTROL A", 100, 250], ["PLOT CONTROL B", i === 1 ? 190 : 200, 250],
      ] as const) page.drawText(text, { x: pt(x), y: pt(y), size: 12, font });
      const choices = i === 0 ? [group, group, unchecked] : i === 3 ? [similarlyNamed] : i === 4 ? [group, duplicate] : i === 5 ? [ocmd] : [group];
      const refs = Object.fromEntries(choices.map((ref, j) => [`L${j}`, ref]));
      page.node.Resources()!.set(PDFName.of("Properties"), doc.context.obj(refs));
      for (const name of Object.keys(refs)) {
        page.pushOperators(PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of("OC"), PDFName.of(name)]));
        page.drawLine({ start: { x: pt(110), y: pt(320) }, end: { x: pt(240), y: pt(360) } });
        page.pushOperators(PDFOperator.of(PDFOperatorNames.EndMarkedContent));
      }
    }
    const bytes = await doc.save();
    const pin = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    await writeFile(file, bytes);
    async function run(expectation: unknown, out: string) {
      await writeFile(manifest, JSON.stringify(expectation));
      const result = spawnSync(process.execPath, [resolve("packages/bim-cli/bin/mutiny.mjs"), "plot-receipt", file,
        "--expect", manifest, "--out", out, "--json"], { encoding: "utf8", timeout: 30_000 });
      if (result.error) throw result.error;
      if (!result.stdout.trim().startsWith("{")) throw new Error(result.stderr || result.stdout || "No plot receipt.");
      const receipt = JSON.parse(result.stdout);
      expect(JSON.parse(await readFile(out, "utf8"))).toEqual(receipt);
      expect(await readFile(file)).toEqual(Buffer.from(bytes));
      expect(receipt.source).toEqual({ sha256: pin.slice(7), bytes: bytes.length });
      expect(result.stdout).not.toContain("another declaration unrelated to this request");
      return { status: result.status, receipt };
    }
    const { status, receipt } = await run({ schema: "external-plot-batch/v1", sourceSha256: pin, pages }, batchOut);
    const fontIssue = "pdf_font_declaration_not_verified", groupIssue = "pdf_optional_content_group_not_verified";
    expect(status).toBe(1);
    expect(receipt.assessment).toEqual({ status: "needs_review", failedPages: [2, 3, 4, 5, 6], unlistedPages: [] });
    expect(receipt.pages.map((page: { assessment: { issues: string[] } }) => page.assessment.issues)).toEqual([
      [], ["wrong_scale"], [fontIssue], [groupIssue], [groupIssue], [groupIssue],
    ]);
    expect(receipt.pages[0].pdfDeclarations).toEqual({ scope: "pdf_page_resource_declarations_only", externalCadPrintLayerCoverage: "unsupported",
      fontNames: [{ name: "Helvetica", state: "observed_declaration" }], optionalContentGroups: [{ name: groupName, state: "observed_declaration" }] });
    expect(receipt.pages[1].pdfDeclarations).toEqual(receipt.pages[0].pdfDeclarations);
    expect(receipt.pages[2].pdfDeclarations.fontNames[0]).toEqual({ name: "Courier", state: "not_observed" });
    expect(receipt.pages.slice(3).map((page: { pdfDeclarations: { optionalContentGroups: { state: string }[] } }) =>
      page.pdfDeclarations.optionalContentGroups[0]!.state)).toEqual(["not_observed", "ambiguous", "unverifiable"]);
    expect(await run(pages[0], singleOut)).toMatchObject({ status: 0, receipt: {
      schema: "external-plot-receipt/v1", renderOrigin: "external_author_pdf", pdfDeclarations: receipt.pages[0].pdfDeclarations,
    } });
  } finally {
    for (const path of [file, manifest, batchOut, singleOut]) await rm(path, { force: true });
    await rmdir(dir);
  }
}, 90_000);

it("checks a complete pinned author set and independently detects cross-axis scale, collinearity and missing titles", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mutiny-author-plot-batch-"));
  const source = join(dir, "author-set.pdf"), manifest = join(dir, "manifest.json");
  const labels = { firstLabel: "CROSS CONTROL A", secondLabel: "CROSS CONTROL B" };
  const pages = Array.from({ length: 4 }, (_, i) => ({ ...expected, page: i + 1, sheetNumber: `A-12${i + 4}`,
    titleBlock: { ...expected.titleBlock, numberText: `A-12${i + 4}` },
    crossScale: { ...labels, modelDistanceMm: 10000, toleranceMm: 0.5 },
  }));
  async function pdf(withDefects: boolean) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const [i, expectation] of pages.entries()) {
      const page = doc.addPage([pt(841), pt(594)]);
      for (const [text, x, y] of [
        [expectation.sheetNumber, 700, 95], [withDefects && i === 2 ? "ANOTHER TITLE" : "SYNTHETIC LEVEL PLAN", 700, 85], ["REV R2", 700, 75],
        ["PLOT CONTROL A", 100, 250], ["PLOT CONTROL B", 200, 250],
        [labels.firstLabel, 350, 380], [labels.secondLabel, withDefects && i === 3 ? 450 : 350, withDefects && i === 3 ? 380 : withDefects && i === 1 ? 462 : 480],
      ] as const) page.drawText(text, { x: pt(x), y: pt(y), size: 12, font });
    }
    return doc.save();
  }
  const digest = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  const good = await pdf(false), flawed = await pdf(true);
  async function invoke(label: string, actual: Uint8Array, expectedDigest: string, expectedPages = pages) {
    await writeFile(source, actual);
    await writeFile(manifest, JSON.stringify({ schema: "external-plot-batch/v1", sourceSha256: expectedDigest, pages: expectedPages }));
    const target = join(dir, `${label}.json`);
    const run = spawnSync(process.execPath, [resolve("packages/bim-cli/bin/mutiny.mjs"), "plot-receipt", source, "--expect", manifest, "--out", target, "--json"], { encoding: "utf8", timeout: 20_000 });
    expect(run.error).toBeUndefined();
    expect(new Uint8Array(await readFile(source))).toEqual(actual);
    const receipt = run.stdout.trim().startsWith("{") ? JSON.parse(run.stdout) : undefined;
    if (receipt?.schema) expect(JSON.parse(await readFile(target, "utf8"))).toEqual(receipt);
    return { exit: run.status, receipt, target, output: run.stderr + run.stdout };
  }
  const valid = await invoke("full", good, digest(good), [...pages].reverse());
  expect(valid).toMatchObject({ exit: 0, receipt: { schema: "external-plot-batch-receipt/v1", renderOrigin: "external_author_pdf", sourcePages: 4,
    assessment: { status: "matches_selected_controls", failedPages: [], unlistedPages: [] } } });
  expect(valid.receipt.pages.map((item: { evidence: { page: number } }) => item.evidence.page)).toEqual([1, 2, 3, 4]);
  expect(valid.receipt.pages[1].assessment.crossScale.angleDeg).toBeCloseTo(90, 5);
  const defect = await invoke("defects", flawed, digest(flawed));
  expect(defect).toMatchObject({ exit: 1, receipt: { assessment: { status: "needs_review", failedPages: [2, 3, 4], unlistedPages: [] } } });
  expect(defect.receipt.pages[1].assessment.issues).toEqual(["wrong_cross_scale"]);
  expect(defect.receipt.pages[1].assessment.measuredSpanMm).toBeCloseTo(100, 5);
  expect(defect.receipt.pages[1].assessment.crossScale.measuredSpanMm).toBeCloseTo(82, 5);
  expect(defect.receipt.pages[2].assessment.issues).toEqual(["title_block"]);
  expect(defect.receipt.pages[3].assessment.issues).toEqual(["scale_controls_not_perpendicular"]);
  const omitted = await invoke("omitted", good, digest(good), pages.slice(0, 3));
  expect(omitted).toMatchObject({ exit: 1, receipt: { assessment: { failedPages: [], unlistedPages: [4] } } });
  const stale = await invoke("stale", flawed, digest(good));
  expect(stale.exit).not.toBe(0);
  expect(stale.output).toMatch(/no longer matches the retained batch digest/);
  await expect(stat(stale.target)).rejects.toMatchObject({ code: "ENOENT" });
}, 90_000);
