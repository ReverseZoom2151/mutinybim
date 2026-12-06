/** @jest-environment node */
import { mkdtemp, readFile, readdir, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asElementId, asRevision, DEFAULT_SETTINGS, payloadDigest, type DrawingItem, type IssueVariantSelection, type ModelState, type Sheet } from "@permitzip/bim-kernel";
import { runIssueVariantsCommand } from "../src/issue-variants";

const sheet: Sheet = { id: asElementId("one-sheet"), version: 1, authoredRev: {}, kind: "sheet", number: "A-100", title: "Internal sheet title", viewIds: [] };
const note: DrawingItem = { id: asElementId("public-note"), version: 1, authoredRev: {}, kind: "drawing_item", shape: "text", ownerId: sheet.id, points: [{ x: 28, y: 32 }], textSize: 5,
  note: { space: "paper", box: { width: 130, height: null, rotation: 0 }, paragraphs: [{ runs: [{ text: "Synthetic public note" }] }], lineSpacing: 1 } };
const model: ModelState = { modelId: "internal-source-model", revision: asRevision(117), settings: DEFAULT_SETTINGS, connections: [], elements: { [sheet.id]: sheet, [note.id]: note } };
const variants: readonly IssueVariantSelection[] = [
  { id: "owner", name: "Owner review", projectLabel: "Synthetic project", monochrome: false, sheets: [{ sheetId: sheet.id, number: "A-100", title: "Owner sheet", views: [], noteIds: [note.id] }] },
  { id: "submission", name: "Submission review", projectLabel: "Synthetic project", monochrome: true, sheets: [{ sheetId: sheet.id, number: "A-100", title: "Submission sheet", views: [], noteIds: [note.id] }] },
];

it("keeps the complete-source pair receipt outside both audience directories", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "mutiny-variant-fixture-"));
  const out = join(tmp, "prepared");
  const printed: string[] = [];
  const io = { stdout: (line: string) => printed.push(line), stderr: () => undefined,
    readFile: async (pathname: string) => new TextEncoder().encode(JSON.stringify(pathname === "model.json" ? model : variants)) };
  try {
    expect(await runIssueVariantsCommand(["pin", "model.json"], io)).toBe(0);
    const snapshot = JSON.parse(printed[0]!).snapshot as string;
    expect(await runIssueVariantsCommand(["prepare", "model.json", "--spec", "variants.json", "--snapshot", snapshot, "--out", out], io)).toBe(0);
    expect((await readdir(out)).sort()).toEqual(["owner", "pair.internal.json", "submission"]);
    const rootBytes = await readFile(join(out, "pair.internal.json"));
    const root = JSON.parse(rootBytes.toString("utf8"));
    expect(root.snapshot).toEqual({ revision: 117, digest: snapshot });
    expect(JSON.parse(printed[1]!).internalReceipt).toEqual({ file: "pair.internal.json", digest: payloadDigest(rootBytes) });
    for (const id of ["owner", "submission"]) {
      expect((await readdir(join(out, id))).sort()).toEqual(["receipt.json", "review.pdf"]);
      const receipt = await readFile(join(out, id, "receipt.json"));
      const pdf = await readFile(join(out, id, "review.pdf"));
      const visible = JSON.parse(receipt.toString("utf8"));
      expect(receipt.toString("utf8")).not.toContain(snapshot);
      expect(visible).not.toHaveProperty("snapshot");
      expect(root.variants.find((entry: { id: string }) => entry.id === id)).toEqual({ id, receiptDigest: payloadDigest(receipt), pdfDigest: payloadDigest(pdf), projectionDigest: visible.projectionDigest });
    }
  } finally {
    for (const id of ["owner", "submission"]) {
      for (const file of ["receipt.json", "review.pdf"]) await unlink(join(out, id, file)).catch(() => undefined);
      await rmdir(join(out, id)).catch(() => undefined);
    }
    await unlink(join(out, "pair.internal.json")).catch(() => undefined);
    await rmdir(out).catch(() => undefined);
    await rmdir(tmp);
  }
});
