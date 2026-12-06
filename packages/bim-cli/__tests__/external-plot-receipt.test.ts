/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";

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
