// SPDX-License-Identifier: Apache-2.0
import { payloadDigest } from "../src/authorship/canonical";
import {
  drawingBundleReferencePath, inspectDrawingBundle, pinDrawingBundle, reopenDrawingBundle,
  type DrawingBundleReceipt, type DrawingBundleStore,
} from "../src/coordination/drawing-bundle";
type Digest = ReturnType<typeof payloadDigest>;

class Store implements DrawingBundleStore {
  readonly blobs = new Map<Digest, Uint8Array>();
  readonly receipts = new Map<Digest, DrawingBundleReceipt>();
  writes = 0;
  async putBlob(digest: Digest, original: Uint8Array) { this.blobs.set(digest, original); this.writes++; }
  async getBlob(digest: Digest) { return this.blobs.get(digest) ?? null; }
  async putReceipt(receipt: DrawingBundleReceipt) { this.receipts.set(receipt.digest, receipt); }
  async getReceipt(digest: Digest) { return this.receipts.get(digest); }
}

const bytes = (value: string) => new TextEncoder().encode(value);
const original = bytes("0\nEOF\n");
const drawing = (path: string) => ({ path, role: "drawing" as const, original });

it("deduplicates bytes without losing distinct relative slots across independently pinned bundles", async () => {
  const store = new Store();
  const a = await pinDrawingBundle({ bundleId: "architecture", revision: "01", files: [
    drawing("plans/a.dxf"), { ...drawing("refs/north.dxf"), role: "asset" },
  ] }, store);
  const b = await pinDrawingBundle({ bundleId: "structure", revision: "02", files: [
    drawing("framing/B.dxf"), { ...drawing("refs/grid.dxf"), role: "asset" },
  ] }, store);

  expect(a.digest).not.toEqual(b.digest);
  expect(store.writes).toBe(1);
  expect((await reopenDrawingBundle(a.digest, store)).files.map((f) => f.path)).toEqual(["plans/a.dxf", "refs/north.dxf"]);
  const reread = await reopenDrawingBundle(b.digest, store);
  expect(reread.files.map((f) => f.path)).toEqual(["framing/B.dxf", "refs/grid.dxf"]);
  reread.files[0]!.original[0] = 77;
  expect(reread.files[1]!.original).toEqual(original);
  expect(await store.getBlob(payloadDigest(original))).toEqual(original);
});

it("does not mistake the fallback PDF for CAD and rejects colliding, ambiguous or nonportable slots before writing", async () => {
  const store = new Store();
  for (const path of ["../out.dxf", "C:\\work\\out.dxf", "/root/out.dxf", "p/CON.dxf", "p/file. /out.dxf"]) {
    await expect(pinDrawingBundle({ bundleId: "bad", revision: "01", files: [drawing(path)] }, store)).rejects.toThrow(/portable/);
  }
  await expect(pinDrawingBundle({ bundleId: "bad", revision: "01", files: [drawing("p/Sheet.dxf"), drawing("P\\sheet.dxf")] }, store)).rejects.toThrow(/same drawing bundle slot/);
  await expect(pinDrawingBundle({ bundleId: "bad", revision: "01", files: [{ ...drawing("p/sheet.pdf"), role: "pdf-fallback" }] }, store)).rejects.toThrow(/not the CAD source/);
  expect(store.writes).toBe(0);
});

it("resolves only the declared logical relative target and never guesses a basename or escapes the bundle", () => {
  expect(drawingBundleReferencePath("plans/level/A.dxf", "..\\refs\\beam.dxf")).toBe("plans/refs/beam.dxf");
  expect(drawingBundleReferencePath("plans/level/A.dxf", "../../shared/grid.dxf")).toBe("shared/grid.dxf");
  expect(drawingBundleReferencePath("plans/A.dxf", "../../other/revision.dxf")).toBe(null);
  expect(drawingBundleReferencePath("plans/A.dxf", "https://example.invalid/ref.dxf")).toBe(null);
  expect(drawingBundleReferencePath("plans/A.dxf", "\\\\computer\\source.dxf")).toBe(null);
});

it("detects altered receipt metadata, changed content and unavailable blobs at reopen", async () => {
  const store = new Store();
  const pinned = await pinDrawingBundle({ bundleId: "a", revision: "01", files: [drawing("source/grid.dxf")] }, store);
  store.receipts.set(pinned.digest, { ...pinned, revision: "02" });
  await expect(reopenDrawingBundle(pinned.digest, store)).rejects.toThrow(/receipt no longer matches/);
  store.receipts.set(pinned.digest, pinned);
  const sha = payloadDigest(original);
  store.blobs.set(sha, bytes("changed"));
  await expect(reopenDrawingBundle(pinned.digest, store)).rejects.toThrow(/source\/grid\.dxf changed/);
  store.blobs.delete(sha);
  await expect(reopenDrawingBundle(pinned.digest, store)).rejects.toThrow(/source\/grid\.dxf are missing/);
});

const section = (name: string, rows: (string | number)[]) => [0, "SECTION", 2, name, ...rows, 0, "ENDSEC"];
const dxf = (...sections: (string | number)[][]) => bytes([...sections.flat(), 0, "EOF", ""].join("\n"));
const xref = (name: string, path: string) => [0, "BLOCK", 2, name, 70, 4, 1, path, 0, "ENDBLK"];

it("reports nested references, exact missing slots, cycles, image/font/plot inputs and independent PDF fallback evidence", async () => {
  const store = new Store();
  const root = dxf(
    section("BLOCKS", xref("FRAME", "../Refs/frame.dxf")),
    section("TABLES", [0, "STYLE", 2, "f", 3, "../fonts/simplify.shx"]),
    section("OBJECTS", [0, "IMAGEDEF", 5, "41", 1, "../images/outline.png", 0, "LAYOUT",
      100, "AcDbPlotSettings", 7, "../plot/standard.ctb", 100, "AcDbLayout", 1, "Layout name", 7, "not-a-style.ctb"]),
  );
  const frame = dxf(section("BLOCKS", [
    ...xref("BACK", "../plans/a.dxf"), ...xref("NESTED", "sub/joists.dxf"), ...xref("OUTSIDE", "../../other.dxf"),
  ]));
  const bundle = await pinDrawingBundle({ bundleId: "Synthetic CAD closure", revision: "01", files: [
    { path: "plans/A.dxf", role: "drawing", original: root },
    { path: "Refs/frame.dxf", role: "asset", original: frame },
    { path: "drafts/joists.dxf", role: "asset", original: frame },
    { path: "fonts/simplify.shx", role: "asset", original: bytes("synthetic supplied font") },
    { path: "plot/standard.ctb", role: "asset", original: bytes("synthetic supplied plot style") },
    { path: "plots/A.pdf", role: "pdf-fallback", original: bytes("%PDF-1.4 synthetic supplied PDF") },
  ] }, store);
  const proof = await inspectDrawingBundle(bundle.digest, store);
  expect(proof.cadCoverage).toBe("incomplete");
  expect(proof.fallbackPdfs).toMatchObject([{ path: "plots/A.pdf" }]);
  expect(proof.dependencies).toHaveLength(7);
  expect(proof.dependencies).toEqual(expect.arrayContaining([
    expect.objectContaining({ state: "cycle", cycle: ["plans/A.dxf", "Refs/frame.dxf", "plans/A.dxf"] }),
    expect.objectContaining({ state: "missing", from: "Refs/frame.dxf", expectedSlot: "Refs/sub/joists.dxf", pinnedSlot: null }),
    expect.objectContaining({ state: "outside-bundle", expectedSlot: null }),
    expect.objectContaining({ state: "missing", expectedSlot: "images/outline.png" }),
    expect.objectContaining({ state: "pinned", declaration: expect.objectContaining({ kind: "font" }) }),
    expect.objectContaining({ state: "pinned", declaration: expect.objectContaining({ kind: "plot-style" }) }),
  ]));
});
