/** @jest-environment node */
import { PDFDocument, degrees, rgb } from "pdf-lib";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { ViewRenderers } from "../src/render/views";
import { decodePng } from "../testing/render-files";

it("draws the selected, rotated PDF crop in a script sheet PNG and flags only failed pages in frame", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([100, 200]).drawRectangle({ width: 100, height: 200, color: rgb(0, 0, 1) });
  const second = doc.addPage([200, 100]);
  second.setRotation(degrees(90));
  second.drawRectangle({ width: 100, height: 100, color: rgb(1, 0, 0) });
  second.drawRectangle({ x: 100, width: 100, height: 100, color: rgb(0, 1, 0) });
  const uri = await doc.saveAsBase64({ dataUri: true });

  let model: ModelState = { modelId: "placed-pages", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  function add(command: Command) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  add({ type: "create_sheet", sheetId: "s", number: "P-1", name: "Placed pages" });
  for (const [page, x] of [[2, 40], [3, 180]] as const) {
    add({ type: "add_drawing_item", ownerId: "s", itemId: "page-" + page, shape: "figure",
      points: [{ x, y: 40 }, { x: x + 100, y: 140 }],
      figure: { kind: "pdf", pdf: { name: "Colours", uri, page, aspect: 0.5, crop: { top: 0.5, bottom: 0, left: 0, right: 0 } } } });
  }

  const renderer = new ViewRenderers({ timeoutMs: 110_000 });
  try {
    const [crop, both] = await renderer.render(model, [140, 280].map(x => ({
      kind: "sheet", targetId: "s", label: "P-1", maxPx: 480,
      regionMm: { min: { x: 40, y: 40 }, max: { x, y: 140 } },
    })));
    expect(crop).not.toHaveProperty("pdfPlaceholderCount");
    expect(both?.pdfPlaceholderCount).toBe(1);
    const { width, height, rgb: pixels } = decodePng(crop!.png, "opaque-rgba");
    // The lower half of the rotated second page is green throughout.
    for (const fraction of [0.25, 0.75]) {
      const at = (Math.floor(height * fraction) * width + Math.floor(width / 2)) * 3;
      expect(Array.from(pixels.slice(at, at + 3))).toEqual([0, 255, 0]);
    }
  } finally {
    renderer.close();
  }
}, 120_000);
