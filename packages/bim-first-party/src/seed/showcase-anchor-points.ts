// SPDX-License-Identifier: Apache-2.0
import { formatLengthImperial, formatSharedFt, supportAnchorPoints, type Command, type ModelState } from "@permitzip/bim-kernel";

/**
 * E-105: where to drill the ceiling anchors for RS-1, the HP-1 feeder saddle
 * on E-104. Its two rods are projected up to the underside of the Level 2
 * slab; a reflected ceiling plan rings and labels each hole, and the note lists
 * them in model and site coordinates with the slab edge and beam distances.
 * The same kernel read runs from a script as `routes.anchorPoints`. Layout
 * data, not anchor design.
 */
export const ANCHOR_POINTS_SHEET = "sheet-e105-anchor-points";
export const ANCHOR_POINTS_PLAN = "view-e105-anchor-points";
const SUPPORT = "hp1-saddle";

export function showcaseAnchorPointsSheet(model: ModelState): Command[] {
  const part = model.elements[SUPPORT];
  if (part?.kind !== "part") return [];
  const set = supportAnchorPoints(model, { supportIds: [SUPPORT] });
  const xs = [part.position.x, ...set.points.map((p) => p.at.x)];
  const ys = [part.position.y, ...set.points.map((p) => p.at.y)];
  const pad = 600;
  const cmds: Command[] = [
    {
      type: "create_view", viewId: ANCHOR_POINTS_PLAN, name: "RS-1 anchor points, Level 1 reflected ceiling", viewType: "ceiling_plan",
      crop: { min: { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad }, max: { x: Math.max(...xs) + pad, y: Math.max(...ys) + pad } },
      props: { level: "Level 1", discipline: "electrical", scale: 8, hiddenCategories: ["run_labels"] },
    },
    {
      type: "add_drawing_item", itemId: "tag-e105-rs1", ownerId: ANCHOR_POINTS_PLAN, shape: "tag",
      points: [{ x: part.position.x, y: part.position.y - 350 }], tag: { elementId: SUPPORT, template: "mark", leader: true },
    },
  ];
  set.points.forEach((p, i) => {
    cmds.push(
      { type: "add_drawing_item", itemId: `e105-hole-${i + 1}`, ownerId: ANCHOR_POINTS_PLAN, shape: "circle", points: [{ x: p.at.x, y: p.at.y }, { x: p.at.x + 25, y: p.at.y }], lineStyle: { weight: "wide" } },
      // RS-1 has two rods: A1's label sits left of its ring, A2's right of its ring, so they never meet.
      { type: "add_drawing_item", itemId: `e105-hole-label-${i + 1}`, ownerId: ANCHOR_POINTS_PLAN, shape: "text", points: [{ x: p.at.x + (i === 0 ? -95 : 40), y: p.at.y - 8 }], text: `A${i + 1}`, textSize: 2.5 },
    );
  });
  const rows = set.points.map((p, i) => ({
    runs: [{
      text: `A${i + 1}  ${p.id}: drill ${formatLengthImperial(p.at.z)} el. into ${p.beamId ? `beam ${p.beamId}` : p.hostSlabId}; site E ${formatSharedFt(p.site.eastWest)} ft, N ${formatSharedFt(p.site.northSouth)} ft; ` +
        `${formatLengthImperial(p.dropMm)} rod drop; ${formatLengthImperial(p.edgeDistanceMm)} to slab edge; ` +
        `${p.beamDistanceMm === null ? "no beam under this slab" : `${formatLengthImperial(p.beamDistanceMm)} to beam face`}; ${p.flags.length ? p.flags.join(", ").replace(/_/g, " ").toUpperCase() : "clear"}.`,
    }],
  }));
  cmds.push(
    { type: "create_sheet", sheetId: ANCHOR_POINTS_SHEET, number: "E-105", name: "CEILING ANCHOR DRILL POINTS", discipline: "electrical", group: "Electrical", sortOrder: 506.5 },
    { type: "place_viewport", viewportId: "vp-e105-anchor-points", sheetId: ANCHOR_POINTS_SHEET, viewId: ANCHOR_POINTS_PLAN, center: { x: 230, y: 300 } },
    {
      type: "create_text_note", itemId: "note-e105-anchor-points", ownerId: ANCHOR_POINTS_SHEET, at: { x: 450, y: 200 }, width: 330, textSize: 2.8,
      paragraphs: [
        { runs: [{ text: `RS-1 ANCHOR POINTS  /  ${set.points.length} HOLES FROM ITS RODS, CODE "ANCHOR"`, bold: true }] },
        { runs: [{ text: `RS-1 carries ${part.supportedRunId ?? "no declared run"}. Each rod is projected straight up to the underside of the slab or beam above. Holes closer than ${formatLengthImperial(set.edgeZoneMm)} to a slab edge, an opening or a beam face are flagged.` }] },
        ...rows,
        ...set.unhosted.map((u) => ({ runs: [{ text: `${u.id}: ${u.reason} Not exported.`, bold: true }] })),
        { runs: [{ text: "Layout data only. Anchor type, embedment, capacity and post-tensioned tendons are not checked. Read the same points with routes.anchorPoints.", italic: true }] },
      ],
    },
  );
  return cmds;
}
