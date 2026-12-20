/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase G-058 names the wall-device-trial kit example and prints its note in
 * clear space, off the native subsystem review note above it and off everything
 * else on the sheet.
 */
import { buildSheetSceneFor } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";

const GAP_MM = 2;

it("the G-058 wall device trial note names the example and prints clear of the sheet's other notes", () => {
  const model = createShowcaseDemoModel("showcase-g058-wall-device-trial");
  const scene = buildSheetSceneFor(model, "sheet-g058", { projectName: "Showcase" });
  const blocks = scene.textBlocks ?? [];
  const printed = blocks.find((b) => b.itemId === "note-g058-wall-device-trial");
  if (!printed) throw new Error("The wall device trial note does not print on G-058");
  const text = JSON.stringify(model.elements["note-g058-wall-device-trial"]);
  expect(text).toContain("wall-device-trial");
  expect(text).toContain("branches.undo");
  const box = (b: typeof printed) => ({ minX: b.origin.x, minY: b.origin.y, maxX: b.origin.x + b.layout.width, maxY: b.origin.y + b.layout.height });
  const note = box(printed);
  const hits = blocks.filter((b) => b !== printed).filter((b) => {
    const o = box(b);
    return o.minX < note.maxX + GAP_MM && o.maxX > note.minX - GAP_MM && o.minY < note.maxY + GAP_MM && o.maxY > note.minY - GAP_MM;
  });
  expect(blocks.map((b) => b.itemId)).toContain("note-g058-interface-review");
  expect(hits.map((b) => b.itemId)).toEqual([]);
});
