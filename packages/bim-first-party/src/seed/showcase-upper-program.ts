// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

const point = (x: number, y: number) => ({ x: 20000 + x, y: 10800 + y });
const rectangle = (x: number, y: number, w: number, h: number) =>
  [point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h)];

/** G-442 uses two small synthetic platforms outside the occupied Showcase buildings. */
export function showcaseUpperProgramCommands(upperMm: number): readonly Command[] {
  const viewId = "view-g442-upper-program";
  const sheetId = "sheet-g442-upper-program";
  const outline = rectangle(0, 0, 12000, 6000);
  return [
    { type: "create_element", elementId: "p606-lower-slab", levelId: "L2", kind: "slab",
      placement: { kind: "area", outline }, size: { thicknessMm: 180 } },
    { type: "create_element", elementId: "p606-upper-slab", levelId: "ROOF", kind: "slab",
      placement: { kind: "area", outline, holes: [rectangle(8500, 1100, 1500, 1000)] }, size: { thicknessMm: 200 } },
    { type: "create_space", spaces: [
      { spaceId: "p606-core", levelId: "L2", number: "G442-C", name: "Retained shaft reference", outline: rectangle(800, 800, 2000, 2000) },
      { spaceId: "p606-existing", levelId: "ROOF", number: "G442-E", name: "Existing upper space", outline: rectangle(9500, 3500, 1500, 1500) },
    ] },
    { type: "route_run", idPrefix: "p606-riser", domain: "duct", levelId: "L2",
      size: { shape: "round", diameter: 150 }, system: { id: "p606-supply", kind: "supply_air", name: "Upper program example supply" },
      elevationMm: 0, riseStyle: "vertical",
      points: [{ ...point(1500, 1500), elevationMm: 0 }, { ...point(1500, 1500), elevationMm: upperMm }] },
    { type: "create_view", viewId, name: "Saved upper program platform", viewType: "floor_plan",
      crop: { min: point(-600, -600), max: point(12600, 6600) }, props: { level: "Roof", scale: 48, viewTemplateId: "vt-arch-plan" } },
    { type: "create_sheet", sheetId, number: "G-442", name: "REVIEW A SAVED UPPER FLOOR PROGRAM",
      discipline: "general", group: "Coordination", sortOrder: 8442, titleBlock: "ansi_b_mutinybim" },
    { type: "create_text_note", itemId: "note-g442-upper-program", ownerId: sheetId, at: { x: 22, y: 17 }, width: 330, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "REVIEW A SAVED UPPER FLOOR PROGRAM", bold: true }] },
        { runs: [{ text: "Run the upper-floor-program example with use_showcase on. Supply the returned review digest to stage a single new space without moving the slab opening, existing space or lower shaft and riser." }] },
        { runs: [{ text: "This unlit synthetic platform is for plan review only. It does not check structural capacity, stair design or clearance." }] },
      ] },
    { type: "place_viewport", viewportId: "vp-g442-upper-program", sheetId, viewId, center: { x: 216, y: 175 }, scale: 48, title: "none" },
  ];
}
