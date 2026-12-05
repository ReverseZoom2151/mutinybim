/** @jest-environment node */
import { intakeDrawing, inventoryDxfAnnotations } from "../src/coordination/drawing-intake";

const source = { key: "arch/A02", revision: "02", discipline: "architecture", name: "Synthetic plans", status: "current", format: "dxf" } as const;
const store = { async savePinnedDrawing() {} };
const encode = (items: readonly (string | number)[]) => new TextEncoder().encode(items.join("\r\n"));
const drawing = (entities: readonly (string | number)[], blocks: readonly (string | number)[] = []) => encode([
  0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC",
  0, "SECTION", 2, "BLOCKS", ...blocks, 0, "ENDSEC",
  0, "SECTION", 2, "ENTITIES", ...entities, 0, "ENDSEC", 0, "EOF", "",
]);

test("locates raw author evidence in model, sheet and block without resolving anything", async () => {
  const bytes = drawing([
    0, "LINE", 8, "Walls", 10, 0, 20, 0, 11, 100, 21, 100,
    0, "INSERT", 5, "a1", 2, "LABEL", 8, "Plan notes", 10, 100, 20, 200,
    0, "ATTRIB", 5, "a2", 2, "ROOM", 1, " Office ", 10, 100, 20, 200,
    0, "SEQEND",
    0, "MTEXT", 5, "a3", 8, "Notes", 3, "ABC ", 1, "DEF", 10, 13, 20, 16,
    0, "DIMENSION", 5, "a4", 67, 1, 410, "A02", 1, "<>", 42, 18.5, 10, 25, 20, 30,
    0, "ACAD_TABLE", 5, "a5", 67, 1, 410, "A02", 1, "Unverified budget",
    0, "OLE2FRAME", 5, "a6", 67, 1, 410, "A02", 310, "FADE",
    0, "ACAD_PROXY_ENTITY", 5, "a6", 8, "Vendor",
    0, "SPLINE", 5, "a8",
    0, "TEXT", 5, "a9", 1, "%<unresolved field>%".repeat(50),
  ], [
    0, "BLOCK", 2, "LABEL", 10, 0, 20, 0, 30, 0,
    0, "ATTDEF", 2, "ROOM", 1, "Room name", 10, 9, 20, 7,
    0, "ENDBLK",
  ]);
  const receipt = await intakeDrawing({ source, bytes }, store);
  const inventory = inventoryDxfAnnotations(receipt, bytes);
  expect(inventory).toMatchObject({ schema: "mutiny-dxf-annotation-inventory/v1", source: receipt.source, omitted: 0,
    counts: { text: 4, dimension: 1, block: 2, table: 1, embedded: 1, proxy: 1, other: 1 } });
  const known = (handle: string) => inventory.entries.find((row) => row.handle === handle);
  expect(known("A1")).toMatchObject({ label: "LABEL", layer: "Plan notes", layout: "Model", disposition: "insertion-only", sourcePosition: { x: 100, y: 200, z: 0 } });
  expect(known("A2")).toMatchObject({ label: "ROOM", rawText: " Office " });
  expect(known("A3")).toMatchObject({ rawText: "ABC DEF", sourcePosition: { x: 13, y: 16, z: 0 } });
  expect(known("A4")).toMatchObject({ family: "dimension", space: "paper", layout: "A02", rawText: "<>" });
  expect(known("A4")).not.toHaveProperty("value");
  expect(known("A5")).toMatchObject({ dxfKind: "ACAD_TABLE", disposition: "manual-review", layout: "A02", rawText: null });
  expect(known("A9")).toMatchObject({ disposition: "manual-review", textClipped: true });
  expect(known("A9")?.rawText).toHaveLength(256);
  const block = inventory.entries.find((row) => row.dxfKind === "ATTDEF");
  expect(block).toMatchObject({ section: "BLOCKS", space: "block-definition", block: "LABEL", layout: null, sourcePosition: { x: 9, y: 7, z: 0 } });
  const raw = new TextDecoder().decode(bytes).split(/\r?\n/);
  for (const row of inventory.entries) {
    expect(raw[row.line - 1]).toBe("0");
    expect(raw[row.line]).toBe(row.dxfKind);
  }
  expect(new Set(inventory.entries.map((row) => row.id)).size).toBe(11);
  expect(JSON.stringify(inventory)).not.toContain("FADE");
  expect(JSON.stringify(inventory)).not.toContain("Unverified budget");
  expect(inventoryDxfAnnotations(JSON.parse(JSON.stringify(receipt)), bytes)).toEqual(inventory);
  expect(() => inventoryDxfAnnotations(receipt, bytes.slice(0, -1))).toThrow("exact original DXF");
  expect(() => inventoryDxfAnnotations({ ...receipt, source: { ...receipt.source, revision: "03" } }, bytes)).toThrow("exact original DXF");
});

test("bounded locations retain unread areas or proxies ahead of plentiful ordinary text", async () => {
  const entities = Array.from({ length: 205 }, (_, i) => [0, "TEXT", 1, `note ${i}`]).flat();
  const bytes = drawing([...entities, 0, "OLE2FRAME", 5, "1"]);
  const receipt = await intakeDrawing({ source, bytes }, store);
  const report = inventoryDxfAnnotations(receipt, bytes);
  expect(report).toMatchObject({ counts: { text: 205, embedded: 1 }, omitted: 6 });
  expect(report.entries).toHaveLength(200);
  expect(report.entries.at(-1)).toMatchObject({ disposition: "manual-review", dxfKind: "OLE2FRAME", handle: "1" });
  expect(report.coverage.warnings).toEqual(expect.arrayContaining([expect.stringContaining("6 entity locations")]));
});

test("follows a reserved paper-space block to its exact non-active sheet name", async () => {
  const bytes = encode([
    0, "SECTION", 2, "TABLES", 0, "BLOCK_RECORD", 2, "*Paper_Space0", 340, "4F", 0, "ENDSEC",
    0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 2, "*Paper_Space0",
    0, "OLE2FRAME", 5, "52", 67, 1, 0, "ENDBLK", 0, "ENDSEC",
    0, "SECTION", 2, "ENTITIES", 0, "ENDSEC",
    0, "SECTION", 2, "OBJECTS", 0, "LAYOUT", 5, "4F", 100, "AcDbPlotSettings", 1, "Do not use this", 100, "AcDbLayout", 1, "A02 - elevations", 0, "ENDSEC", 0, "EOF", "",
  ]);
  const receipt = await intakeDrawing({ source, bytes }, store);
  expect(inventoryDxfAnnotations(receipt, bytes)).toMatchObject({
    counts: { block: 0, embedded: 1 }, entries: [{ space: "paper", block: "*Paper_Space0", layout: "A02 - elevations", handle: "52", disposition: "manual-review" }],
  });
});
