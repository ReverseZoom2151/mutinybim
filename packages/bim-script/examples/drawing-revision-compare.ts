/**
 * Compare two revisions of a linked drawing that comes as a DXF and its PDF
 * sheet. Revision B adds a partition to the DXF but its reissued PDF still
 * shows revision A's plan: the report names the change the sheet is missing.
 * Read-only: it links the four files as underlays and changes nothing else.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

type Line = { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number; readonly layer: string };

// Drawing millimetres. The PDF sheet is the same plan printed at 1:100, in PDF points.
const ROOM: readonly Line[] = [
  { x1: 0, y1: 0, x2: 8000, y2: 0, layer: "A-WALL" },
  { x1: 8000, y1: 0, x2: 8000, y2: 5000, layer: "A-WALL" },
  { x1: 8000, y1: 5000, x2: 0, y2: 5000, layer: "A-WALL" },
  { x1: 0, y1: 5000, x2: 0, y2: 0, layer: "A-WALL" },
];
const PARTITION: Line = { x1: 5000, y1: 0, x2: 5000, y2: 3200, layer: "A-WALL" };
const POINTS_PER_MM = 72 / 25.4 / 100;
const printed = (lines: readonly Line[]) =>
  lines.map((l) => ({ x1: l.x1 * POINTS_PER_MM, y1: l.y1 * POINTS_PER_MM, x2: l.x2 * POINTS_PER_MM, y2: l.y2 * POINTS_PER_MM, layer: "PDF-000000" }));

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["drawing_underlay"] },
  parameters: {},
  run(ctx) {
    ctx.label("Compare revision A and B of a DXF and its PDF sheet");
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const host = { kind: "level" as const, level };
    const cad = (name: string, lines: readonly Line[]) =>
      documents.linkCad(ctx, { name, format: "dxf", host, cadUnit: "mm", vectors: { unit: "mm", layers: [{ name: "A-WALL" }], segments: lines } });
    const pdf = (name: string, lines: readonly Line[]) =>
      documents.linkCad(ctx, { name, format: "pdf", page: 1, host, paperScale: "1:100", vectors: { layers: [{ name: "PDF-000000" }], segments: printed(lines) } });

    const before = { cad: cad("A-101 rev A.dxf", ROOM), pdf: pdf("A-101 rev A.pdf", ROOM) };
    const after = { cad: cad("A-101 rev B.dxf", [...ROOM, PARTITION]), pdf: pdf("A-101 rev B.pdf", ROOM) };
    // Show only revision B's DXF; the others stay linked for the record.
    for (const id of [before.cad, before.pdf, after.pdf]) documents.editUnderlay(ctx, id, { visible: false });

    ctx.report("DXF revision A to B", documents.compareUnderlayRevisions(ctx, before.cad, after.cad));
    const pair = documents.compareDrawingPairRevisions(ctx, { before, after }, { pairTolerance: units.mm(50) });
    ctx.report("DXF and PDF agree?", { summary: pair.summary, agreed: pair.agreedCount, cadOnly: pair.cadOnly, sheetOnly: pair.sheetOnly });
  },
});
