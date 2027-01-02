// SPDX-License-Identifier: Apache-2.0
import { lengthText, visitOrder, type Command, type PartTypeDefinition, type VisitOrderPlan } from "@permitzip/bim-kernel";

/**
 * E-173 (#5289): fourteen smoke detectors and a panel on Level 1, far outside the campus, numbered in the order
 * `routes.visitOrder` proposes for an open wiring path from the panel, with square-run distances. The note sets
 * that order's length beside nearest-first's. Synthetic, and hidden in every other view.
 */
export const VISIT_ORDER_SHEET = "sheet-e173";
export const VISIT_ORDER_PLAN = "view-e173-plan";
export const VISIT_ORDER_NOTE = "note-e173";
export const VISIT_ORDER_PANEL = "e173-panel";
const GROUP = "group-e173";

const FT = 304.8;
// Far outside the campus, clear of the other demonstration corners.
const X0 = 1_520_000;
const Y0 = 1_520_000;
const pt = (xFt: number, yFt: number) => ({ x: X0 + xFt * FT, y: Y0 + yFt * FT });

/** The panel on the west wall, and the detectors as a ceiling layout would leave them: feet from the room's south-west corner. */
const PANEL_AT = pt(0, 18);
const SPOTS_FT: readonly (readonly [number, number])[] = [
  [6, 20], [14, 4], [22, 30], [30, 12], [8, 32], [38, 26], [46, 6], [54, 20], [16, 16], [42, 34], [26, 4], [50, 32], [34, 20], [4, 8],
];
export const VISIT_ORDER_DEVICES: readonly { readonly id: string; readonly at: { readonly x: number; readonly y: number } }[] =
  SPOTS_FT.map(([x, y], i) => ({ id: `e173-sd-${i + 1}`, at: pt(x, y) }));

const PANEL_TYPE: PartTypeDefinition = {
  familyName: "Fire alarm panel", typeName: "Sample", category: "electrical_device",
  typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [400, 150, 600] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [400, 150], pen: "medium", fill: "solid" }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};
const DETECTOR_TYPE: PartTypeDefinition = {
  familyName: "Smoke detector", typeName: "Sample", category: "electrical_device",
  typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors: [],
  geometry: [{ kind: "cylinder", center: [0, 0, 0], radius: 70, height: 40, axis: "z" }],
  symbol: [{ kind: "circle", center: [0, 0], radius: 150, pen: "medium" }],
  source: { kind: "builtin", libraryVersion: "showcase" },
};

/** What `routes.visitOrder` gives for these devices: an open path from the panel, square-run distances, in millimetres. */
export function showcaseVisitOrderPlan(): VisitOrderPlan {
  const plan = visitOrder({ start: PANEL_AT, points: VISIT_ORDER_DEVICES.map((d) => d.at), distance: "square" });
  if (plan.status !== "ordered") throw new Error(`showcase: E-173 visit order refused (${plan.reason})`);
  return plan;
}

/** The panel, the detectors marked SD-1… in the proposed order, the plan, the sheet and the note. */
export function showcaseVisitOrder(): readonly Command[] {
  const plan = showcaseVisitOrderPlan();
  const markOf = new Map(plan.order.map((device, k) => [device, `SD-${k + 1}`]));
  const ft = (valueMm: number) => lengthText(Math.round(valueMm), "imperial");
  const ids = [VISIT_ORDER_PANEL, ...VISIT_ORDER_DEVICES.map((d) => d.id)];
  return [
    { type: "create_group", groupId: GROUP, name: "E-173 Devices in a proposed visiting order", description: "Smoke detectors numbered in the order routes.visitOrder proposes from the panel; shown only on E-173.", defaultVisibility: "hide" },
    { type: "place_part", partId: VISIT_ORDER_PANEL, typeId: "showcase:e173-panel@1", partType: PANEL_TYPE, levelId: "L1", position: PANEL_AT, offsetMm: Math.round(4 * FT), mark: "FACP-E173" },
    ...VISIT_ORDER_DEVICES.map((d, i): Command => ({
      type: "place_part", partId: d.id, typeId: "showcase:e173-smoke-detector@1", partType: DETECTOR_TYPE, levelId: "L1", position: d.at, offsetMm: Math.round(9 * FT), mark: markOf.get(i) ?? d.id,
    })),
    { type: "assign_elements_to_group", ids, groupId: GROUP },
    {
      type: "create_view", viewId: VISIT_ORDER_PLAN, name: "Smoke detectors in a proposed visiting order", viewType: "floor_plan",
      crop: { min: pt(-4, -2), max: pt(58, 38) },
      props: { level: "Level 1", discipline: "electrical", scale: 48, showLineCodes: false, groupDisplay: { [GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: VISIT_ORDER_SHEET, number: "E-173", name: "DEVICES IN A PROPOSED VISITING ORDER", discipline: "electrical", group: "Electrical", sortOrder: 573 },
    { type: "place_viewport", viewportId: "vp-e173-plan", sheetId: VISIT_ORDER_SHEET, viewId: VISIT_ORDER_PLAN, center: { x: 470, y: 330 }, scale: 48 },
    {
      type: "create_text_note", itemId: VISIT_ORDER_NOTE, ownerId: VISIT_ORDER_SHEET, at: { x: 70, y: 90 }, width: 250, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "DEVICES IN A PROPOSED VISITING ORDER", bold: true }] },
        { runs: [{ text: `routes.visitOrder ordered the ${VISIT_ORDER_DEVICES.length} detectors as an open path from FACP-E173, with square-run distances. The marks SD-1 to SD-${VISIT_ORDER_DEVICES.length} follow that order.` }] },
        { runs: [{ text: "Proposed order: ", bold: true }, { text: `${ft(plan.total)} (${plan.method === "exact" ? "exact" : "nearest-first, then 2-opt and Or-opt"}).` }] },
        { runs: [{ text: "Nearest-first: ", bold: true }, { text: `${ft(plan.nearestFirstTotal)}, ${ft(plan.nearestFirstTotal - plan.total)} longer.` }] },
        { runs: [{ text: "Centre-to-centre lengths in plan, computed when the Showcase was built. It draws no wiring and checks no circuit, spacing or code." }] },
      ],
    },
  ];
}
