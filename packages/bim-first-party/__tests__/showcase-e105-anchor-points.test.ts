/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * Showcase E-105 rings and lists the anchor points the kernel finds for RS-1,
 * the HP-1 feeder saddle on E-104: one per rod, at the Level 2 slab underside.
 */
import { buildSheetSceneFor, frameForViewport, sheetViewports, supportAnchorPoints } from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "../src/seed";
import { ANCHOR_POINTS_PLAN, ANCHOR_POINTS_SHEET } from "../src/seed/showcase-anchor-points";

const showcase = createShowcaseDemoModel("showcase-e105-anchor-points");

it("finds RS-1's two rods under the Level 2 slab, clear of its edge and beams", () => {
  const set = supportAnchorPoints(showcase, { supportIds: ["hp1-saddle"] });
  expect(set.unhosted).toEqual([]);
  expect(set.siteDefined).toBe(true);
  expect(set.points.map((p) => [p.id, p.source, p.runId, p.hostSlabId, p.beamId, p.at, p.flags])).toEqual([
    ["hp1-saddle#1", "rod", "hp1-raceway-s1", "slab-l2-main", null, { x: 261, y: 1722, z: 3455 }, []],
    ["hp1-saddle#2", "rod", "hp1-raceway-s1", "slab-l2-main", null, { x: 349, y: 1722, z: 3455 }, []],
  ]);
});

it("E-105 rings each hole on a reflected ceiling plan and lists it beside the plan", () => {
  const sheet = showcase.elements[ANCHOR_POINTS_SHEET];
  if (sheet?.kind !== "sheet") throw new Error("Missing sheet E-105");
  expect(sheet.number).toBe("E-105");
  const view = showcase.elements[ANCHOR_POINTS_PLAN];
  expect(view).toMatchObject({ kind: "view", viewType: "ceiling_plan" });
  const rings = Object.values(showcase.elements).filter((e) => e.kind === "drawing_item" && e.ownerId === ANCHOR_POINTS_PLAN && e.shape === "circle");
  expect(rings.map((r) => (r as unknown as { points: { x: number; y: number }[] }).points[0])).toEqual([{ x: 261, y: 1722 }, { x: 349, y: 1722 }]);

  const scene = buildSheetSceneFor(showcase, sheet.id, { projectName: "Showcase" });
  const note = (scene.textBlocks ?? []).find((b) => b.itemId === "note-e105-anchor-points");
  if (!note) throw new Error("The anchor note does not print on E-105");
  const text = note.layout.lines.map((l) => l.pieces.map((p) => p.text).join("").trim()).join(" ");
  expect(text).toContain("hp1-saddle#1: drill 11'-4\" el. into slab-l2-main");
  expect(text).toContain("hp1-saddle#2");
  const [vp] = sheetViewports(showcase, sheet);
  if (!vp) throw new Error("E-105 has no viewport");
  const f = frameForViewport(showcase, vp.viewport, vp.view);
  expect(f.center.x + f.size.x / 2).toBeLessThan(note.origin.x);
});
