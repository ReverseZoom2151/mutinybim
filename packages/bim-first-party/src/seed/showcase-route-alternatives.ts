// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/** Separate ground-floor review area. The wall is native, but no alternatives are saved. */
export function showcaseRouteAlternatives(): readonly Command[] {
  const viewId = "view-route-alternatives";
  const line = (id: string, pattern: "dotted" | "dashed" | "center", points: readonly (readonly [number, number])[]): Command => ({
    type: "add_drawing_item", itemId: `show-alternatives-diagram-${id}`, ownerId: viewId, shape: "polyline",
    points: points.map(([x, y]) => ({ x, y })), lineStyle: { pattern, weight: "medium" },
  });
  const caption = (id: string, text: string, x: number, y: number): Command =>
    ({ type: "add_drawing_item", itemId: `show-alternatives-caption-${id}`, ownerId: viewId, shape: "text", text, textSize: 3, points: [{ x, y }] });
  return [
    { type: "create_elements", idPrefix: "show-alternatives-wall", levelId: "L1", kind: "wall",
      points: [{ x: 46000, y: 4300 }, { x: 46000, y: 5700 }], size: { thicknessMm: 200, heightMm: 4300 } },
    { type: "create_view", viewId, name: "Synthetic route options (lines are diagrams)",
      viewType: "floor_plan", crop: { min: { x: 40000, y: 3800 }, max: { x: 52000, y: 8200 } },
      props: { level: "Level 1", scale: 30, cutHeightMm: 2800, discipline: "electrical" } },
    { type: "create_sheet", sheetId: "sheet-m154", number: "M-154", name: "PROFILE ROUTE ALTERNATIVES — SYNTHETIC", discipline: "electrical" },
    { type: "place_viewport", viewportId: "vp-route-alternatives", sheetId: "sheet-m154", viewId, center: { x: 390, y: 320 } },
    line("direct", "dotted", [[41000, 5000], [51000, 5000]]),
    line("shallow", "dashed", [[41000, 5000], [41000, 5900], [51000, 5900], [51000, 5000]]),
    line("north", "center", [[41000, 5000], [41000, 7000], [51000, 7000], [51000, 5000]]),
    caption("direct", "Direct: intersects wall", 41600, 4840),
    caption("shallow", "Shallow: insufficient gap", 41600, 5720),
    caption("north", "North: clear of this wall", 41600, 7330),
    { type: "create_text_note", itemId: "note-route-alternatives", ownerId: "sheet-m154", at: { x: 41, y: 58 }, width: 650,
      paragraphs: [
        { runs: [{ text: "PROFILE ROUTE ALTERNATIVES", bold: true }] },
        { runs: [{ text: "The wall is native model geometry. Dashed route lines are diagrams, not saved routes." }] },
        { runs: [{ text: "Direct: overlaps the wall. Shallow detour: below the minimum gap. North detour: clear of the named wall." }] },
        { runs: [{ text: "An unavailable obstacle makes the detour unknown. Only a separate checked and approved edit can create a route." }] },
      ],
    },
  ];
}
