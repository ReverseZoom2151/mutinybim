/** @jest-environment node */
import { createHash } from "node:crypto";
import { documents } from "@permitzip/bim-script";
import { PDFDocument } from "pdf-lib";
import { runMutiny } from "../src/cli";
import { reviewPdfGanttBytes } from "../src/pdf-gantt-review";

const digest = (bytes: Uint8Array, alg = "sha512") => `${alg}:${createHash(alg).update(bytes).digest("hex")}`;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const region = (page = 1) => ({ kind: "pdf_page", page, region: { left: 0.1, top: 0.4, right: 0.2, bottom: 0.5 } });
const pending = (page = 1) => ({ state: "pending", locator: region(page) });
const confirmed = (date: string, page = 1) => ({ state: "confirmed", locator: region(page), date, reviewRef: "review-a" });

async function fixture(pages = 2) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([600, 800]).drawText(`Synthetic schedule page ${i + 1}`, { x: 65, y: 430 });
  return doc.save();
}

function layout(pdf: Uint8Array, algorithm = "sha512") {
  return {
    format: "mutiny-pdf-gantt-layout-v1", source: { assetRef: "programme-01", digest: digest(pdf, algorithm) },
    rows: [
      { id: "survey", label: "Survey", start: confirmed("2026-03-02"), endExclusive: confirmed("2026-03-09", 2) },
      { id: "handover", label: "Handover", start: confirmed("2026-03-09"), endExclusive: pending() },
      { id: "delivery", label: "Delivery", start: confirmed("2026-03-20"), endExclusive: confirmed("2026-03-19") },
    ],
  };
}

test.each(["sha256", "sha384", "sha512"])("exact PDF %s supports mixed confirmed, pending and contradictory declarations", async (algorithm) => {
  const pdf = await fixture(), anchors = layout(pdf, algorithm), bytes = encode(anchors);
  const result = await reviewPdfGanttBytes(pdf, bytes);
  expect(result.verification).toEqual({ checked: "exact_pdf_bytes_and_page_bounds", byteLength: pdf.length, pageCount: 2, layoutDigest: digest(bytes) });
  expect(result.rows).toMatchObject([
    { state: "confirmed_interval", planned: { start: "2026-03-02", endExclusive: "2026-03-09" }, endExclusive: { locator: { page: 2 } } },
    { state: "pending_endpoint", planned: null, endExclusive: { locator: { page: 1 } } },
    { state: "conflicting_dates", planned: null },
  ]);
  expect(documents.reviewPdfGantt(anchors)).toEqual({ format: result.format, source: result.source, rows: result.rows, plannedOnly: true, sourceCheck: "not_performed" });
});

test("refuses revised content, out-of-document pages and non-PDF hashed bytes", async () => {
  const pdf = await fixture(), newPdf = await fixture(1);
  await expect(reviewPdfGanttBytes(newPdf, encode(layout(pdf)))).rejects.toThrow("exact bytes");
  await expect(reviewPdfGanttBytes(newPdf, encode(layout(newPdf)))).rejects.toThrow("outside the exact PDF");
  const plain = Buffer.from("Not a PDF.");
  await expect(reviewPdfGanttBytes(plain, encode(layout(plain)))).rejects.toThrow("not a PDF");
});

test("a declared interval needs real dates and nonempty regions, with strict pending input and unique rows", async () => {
  const anchors = layout(await fixture());
  const first = anchors.rows[0]!;
  const read = (row: unknown) => documents.reviewPdfGantt({ ...anchors, rows: [row] });
  expect(() => read({ ...first, start: confirmed("2025-02-29") })).toThrow("Invalid PDF Gantt layout");
  expect(() => read({ ...first, start: { ...pending(), date: "2026-01-02" } })).toThrow("Invalid PDF Gantt layout");
  expect(() => read({ ...first, start: { ...pending(), locator: { ...region(), region: { ...region().region, bottom: 0.3 } } } })).toThrow("Invalid PDF Gantt layout");
  expect(() => documents.reviewPdfGantt({ ...anchors, rows: [first, first] })).toThrow("is repeated");
  expect(read({ ...first, endExclusive: confirmed("2026-03-02") }).rows[0]!.state).toBe("conflicting_dates");
});

test("real CLI route writes a separate review, never overwrites the PDF or layout and refuses stale evidence", async () => {
  const pdf = await fixture(), anchors = encode(layout(pdf));
  const files = new Map<string, Uint8Array>([["schedule.pdf", pdf], ["layout.json", anchors]]);
  const out: string[] = [], err: string[] = [], writes: string[] = [];
  const io = { repoRoot: ".", readFile: async (path: string) => files.get(path)!, readFileIfExists: async (path: string) => files.get(path) ?? null,
    writeFile: async (path: string, value: Uint8Array) => { files.set(path, value); writes.push(path); },
    stdout: (s: string) => { out.push(s); }, stderr: (s: string) => { err.push(s); } };
  const run = (...args: string[]) => runMutiny(["schedule", "gantt", "schedule.pdf", "--layout", "layout.json", ...args], io);
  expect(await run("--out", "review.json", "--json")).toBe(0);
  expect(JSON.parse(out[0]!)).toEqual(JSON.parse(new TextDecoder().decode(files.get("review.json"))));
  expect(await run("--out", "schedule.pdf")).toBe(1);
  expect(await run("--out", "layout.json")).toBe(1);
  expect(files.get("schedule.pdf")).toBe(pdf);
  expect(files.get("layout.json")).toBe(anchors);
  files.set("schedule.pdf", await fixture(1));
  expect(await run("--out", "stale.json")).toBe(1);
  expect(err).toEqual([expect.stringContaining("Will not replace"), expect.stringContaining("Will not replace"), expect.stringContaining("exact bytes")]);
  expect(writes).toEqual(["review.json"]);
});
