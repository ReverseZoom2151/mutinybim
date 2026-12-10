// SPDX-License-Identifier: Apache-2.0
import { sha256HexOf, type Command, type UnderlayVectorSegment, type Vec2 } from "@permitzip/bim-kernel";

/** Entirely synthetic, open bent marks. The example uses explicit stored segment selections, never inferred groups. */
const marks: readonly (readonly Vec2[])[] = [
  [{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 32 }, { x: 50, y: 41 }],
  [{ x: 120, y: 40 }, { x: 140, y: 40 }, { x: 140, y: 52 }, { x: 150, y: 61 }],
  [{ x: 230, y: 50 }, { x: 260, y: 50 }, { x: 260, y: 68 }, { x: 275, y: 81.5 }],
  [{ x: 360, y: 40 }, { x: 340, y: 40 }, { x: 340, y: 52 }, { x: 330, y: 61 }],
  [{ x: 80, y: 150 }, { x: 80, y: 170 }, { x: 68, y: 170 }, { x: 59, y: 180 }],
  [{ x: 175, y: 120 }, { x: 195, y: 120 }, { x: 195, y: 132 }, { x: 206, y: 141 }],
];
export const SHOWCASE_VECTOR_MARK_SEGMENTS: readonly UnderlayVectorSegment[] =
  marks.flatMap(points => points.slice(1).map(({ x, y }, i) => [points[i]!.x, points[i]!.y, x, y, 0] as const));

/** ASCII-only synthetic PDF with an actual xref. Independent PDF intake tests read these exact bytes. */
export function showcaseVectorMarksPdf(): string {
  const commands = ["0 0 0 RG", "1 w", ...marks.map(points => points.map(({x,y},i) => [x,y,i ? "l" : "m"].join(" ")).join(" ") + " S")].join("\n") + "\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 210] /Resources << >> /Contents 4 0 R >>",
    "<< /Length " + commands.length + " >>\nstream\n" + commands + "endstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const start = pdf.length;
    pdf += [String(i + 1) + " 0 obj", object, "endobj", ""].join("\n");
    return start;
  });
  const xref = pdf.length;
  return pdf + ["xref", "0 5", "0000000000 65535 f ", ...offsets.map(n => String(n).padStart(10, "0") + " 00000 n "),
    "trailer", "<< /Size 5 /Root 1 0 R >>", "startxref", String(xref), "%%EOF", ""].join("\n");
}
export const SHOWCASE_VECTOR_MARK_DIGEST = "sha256:" + sha256HexOf(showcaseVectorMarksPdf());

export function showcaseVectorMarksReview(): readonly Command[] {
  const sheetId = "sheet-g908-vector-review", viewId = "view-g908-vector-review";
  const at = { x: -30000, y: -30000 };
  return [
    { type: "create_sheet", sheetId, number: "G-908", name: "PINNED VECTOR MARK REVIEW", discipline: "general", group: "Coordination" },
    { type: "create_view", viewId, name: "Synthetic vector controls", viewType: "floor_plan",
      crop: { min: { x: at.x, y: at.y }, max: { x: at.x + 4000, y: at.y + 2100 } },
      props: { level: "Level 1", scale: 35, discipline: "general" } },
    { type: "place_underlay", underlayId: "underlay-review-vector-marks", levelId: "L1", viewOnlyId: viewId, modelAt: at,
      source: { format: "pdf", page: 1, provider: "showcase", ref: "synthetic-vector-mark-controls.pdf",
        name: "Synthetic vector mark controls", sourceFileDigest: SHOWCASE_VECTOR_MARK_DIGEST },
      calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, distanceMm: 1000 },
      vectors: { layers: [{ name: "PDF" }], segments: SHOWCASE_VECTOR_MARK_SEGMENTS, bounds: { minX: 20, minY: 20, maxX: 360, maxY: 180 } } },
    { type: "place_viewport", viewportId: "vp-g908-vector-review", sheetId, viewId, center: { x: 225, y: 145 } },
    { type: "create_text_note", itemId: "note-g908-vector-review", ownerId: sheetId, at: { x: 38, y: 47 }, width: 440,
      paragraphs: [
        { runs: [{ text: "PINNED VECTOR MARKS - NO AUTOMATIC COUNT", bold: true }] },
        { runs: [{ text: "Bottom row: exemplar, exact translation, scaled mark, mirrored mark. Top row: right-angle rotation and changed geometry." }] },
        { runs: [{ text: "Use review-vector-mark-transforms to check the selected stored PDF segments. Raster or unclear evidence stays unmeasured." }] },
      ] },
  ];
}
