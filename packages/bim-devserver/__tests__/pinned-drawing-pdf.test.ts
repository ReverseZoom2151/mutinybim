/** @jest-environment node */
import { execFileSync } from "node:child_process";
import path from "node:path";

/** A two-page PDF made entirely for this test, including ordinary cross-reference offsets. */
function specimen(): Buffer {
  const stream = (text: string) => `<< /Length ${Buffer.byteLength(text)} >>\nstream\n${text}endstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 5 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 6 0 R >>",
    stream("20 20 m 30 30 l S\n"),
    stream("q 1 0 0 1 5 6 cm 10 20 m 110 20 l S Q\n20 20 m 25 25 27 25 40 20 c S\n"),
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f \n"];
  for (const [i, object] of objects.entries()) {
    offsets.push(`${String(Buffer.byteLength(pdf)).padStart(10, "0")} 00000 n \n`);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = Buffer.byteLength(pdf);
  return Buffer.from(`${pdf}xref\n0 ${offsets.length}\n${offsets.join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
}

test("pins actual PDF bytes and reads the requested page with the installed PDF.js", () => {
  // PDF.js ships as ESM. Run the same loader the host uses instead of a Jest mock.
  const script = `
    import { readFileSync } from "node:fs";
    import { mkdtemp, readdir, rmdir, unlink } from "node:fs/promises";
    import os from "node:os";
    import path from "node:path";
    import { openPinnedDrawingFiles } from "./packages/bim-devserver/src/pinned-drawing-files.ts";
    import { readStraightPdfPage } from "./packages/bim-devserver/src/pinned-drawing-pdf.ts";
    import { intakeDrawing, drawingBytesMatch, drawingReceiptMatches } from "./packages/bim-kernel/src/coordination/drawing-intake.ts";
    import { acceptDrawingCoordinates, normalizeDrawingFeatures, restoreDrawingCoordinates } from "./packages/bim-kernel/src/coordination/coordinate-setup.ts";
    const bytes = Buffer.from(readFileSync(0, "utf8"), "base64");
    const dir = await mkdtemp(path.join(os.tmpdir(), "mutiny-pinned-cad-"));
    try {
    const files = openPinnedDrawingFiles(dir);
    const input = { bytes, page: 2, readPdfPage: readStraightPdfPage,
      source: { key: "A201", revision: "02", discipline: "architecture", name: "Synthetic overlay", status: "current", format: "pdf" }
    };
    const [receipt, duplicate] = await Promise.all([intakeDrawing(input, files), intakeDrawing(input, files)]);
    if (duplicate.id !== receipt.id) throw new Error("Retry did not keep the same ID");
    const a = { x: 15, y: 26, z: 0 }, b = { x: 115, y: 26, z: 0 };
    const accepted = acceptDrawingCoordinates(receipt, {
      frame: { modelId: "pdf-study", levelId: "L1" }, sourceUnit: "pdf-point", realPerPaper: 72 / 25.4, sourceOrigin: a,
      modelOriginMm: { x: 700, y: 500, z: 3000 }, rotationDeg: 0,
      site: { basePoint: { x: 0, y: 0, z: 0 }, basePointShared: { eastWest: 10000, northSouth: 10000, elevation: 0 }, trueNorthDeg: 0, verticalDatum: "Local" },
      controlPoints: [{ id: "A", source: a, expectedSharedMm: { eastWest: 10700, northSouth: 10500, elevation: 3000 } },
        { id: "B", source: b, expectedSharedMm: { eastWest: 10800, northSouth: 10500, elevation: 3000 } }], tolerance: { value: 0.1, unit: "mm" },
    }, "synthetic-reviewer");
    await files.saveCoordinates(accepted);
    const reopened = openPinnedDrawingFiles(dir);
    const artifact = await reopened.loadPinnedDrawing(receipt.id);
    const restored = restoreDrawingCoordinates(artifact.receipt, await reopened.loadCoordinates(accepted.id));
    const saved = drawingReceiptMatches(artifact.receipt) && drawingBytesMatch(artifact.receipt, artifact.bytes) && Buffer.compare(bytes, artifact.bytes) === 0;
    const entries = (await readdir(dir)).length;
    console.log(JSON.stringify({ saved, entries, receipt: artifact.receipt, normalized: normalizeDrawingFeatures(artifact.receipt, restored) }));
    } finally {
      for (const name of await readdir(dir)) await unlink(path.join(dir, name));
      await rmdir(dir);
    }
  `;
  const stdout = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", script], {
    cwd: path.resolve(__dirname, "../../.."), input: specimen().toString("base64"), encoding: "utf8", timeout: 30_000,
  });
  const result = JSON.parse(stdout.trim().split("\n").at(-1)!);
  expect(result).toMatchObject({
    saved: true, entries: 2, receipt: { source: { page: 2, units: "pdf-point" }, geometry: "linework" },
    normalized: { features: [{ localKey: "pdf:2:1", points: [{ x: 700, y: 500, z: 3000 }, { x: 800, y: 500, z: 3000 }] }] },
  });
  expect(result.receipt.features).toEqual([expect.objectContaining({ points: [{ x: 15, y: 26, z: 0 }, { x: 115, y: 26, z: 0 }] })]);
}, 35_000);
