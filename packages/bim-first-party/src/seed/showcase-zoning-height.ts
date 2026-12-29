// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { ZONING_ENVELOPE_SHEET_ID, evaluateZoningEnvelope, zoningEnvelopeSheetOptions, type ZoningEnvelopeInput } from "@permitzip/bim-pack-civil";
import { MASSING_LOT } from "./showcase-massing-options";

/**
 * C-137: Lot M-1's zoning envelope with its height: the buildable footprint
 * its setbacks leave, up to a 75 ft height cap, and two of the C-121 massing
 * options checked against that cap. Each block is a live calculation block
 * (`civil.zoning_envelope`): each time the sheet draws or prints, it derives
 * the footprint again from the lot, builds the envelope solid and checks the
 * option's highest slab, so adding, moving or deleting a floor shows on the
 * sheet. The cap is measured from the top of each option's lowest floor, as
 * stated in the control (C-121's massing fit measures the same way). The
 * figures are made up.
 */
export const ZONING_HEIGHT_SHEET = "sheet-c137";
export const ZONING_HEIGHT_BLOCKS = { bar: "c137-bar", tower: "c137-tower" } as const;

const TABLE = "Synthetic zoning table for the Showcase massing lot (made-up figures)";
const FT = 304.8;
const X0 = 1_400_000;
const Y0 = -1_000_000;
const P = (x: number, y: number) => ({ x: Math.round(X0 + x * FT), y: Math.round(Y0 + y * FT) });

/** The same inputs as the zoning-envelope-height example. Edge 0 is the lot's south (front) edge. */
export function showcaseZoningHeightInput(massingGroupId: string): ZoningEnvelopeInput {
  return {
    parcelId: MASSING_LOT,
    display: "imperial",
    edges: ["front", "side", "rear", "side"],
    setbacks: {
      front: { valueMm: 15 * FT, source: TABLE + ", front yard", verified: true },
      side: { valueMm: 10 * FT, source: TABLE + ", side yard", verified: true },
      rear: { valueMm: 20 * FT, source: TABLE + ", rear yard", verified: true },
    },
    height: { valueMm: 75 * FT, source: TABLE + ", maximum height", verified: true, measuredFrom: "lowest_floor" },
    massingGroupId,
  };
}

const OPTIONS = [
  { key: "bar", group: "massing-opt-bar", name: "OPTION A: BAR", expect: "inside" },
  { key: "tower", group: "massing-opt-tower", name: "OPTION C: PODIUM AND TOWER", expect: "outside" },
] as const;

export function showcaseZoningHeight(model: ModelState): readonly Command[] {
  for (const o of OPTIONS) {
    const env = evaluateZoningEnvelope(model, showcaseZoningHeightInput(o.group), { complete: true, holdsAll: () => true });
    if ("refused" in env) throw new Error(`Showcase C-137: ${env.refused}`);
    if (env.state !== "derived" || !env.solid || env.drawn?.fit !== "matches" || env.massing?.result !== o.expect) {
      throw new Error(`Showcase C-137 ${o.group}: ${[...env.reasons, env.drawn?.message ?? "no drawn setback zone", env.massing?.message ?? "no massing"].join(" ")}`);
    }
  }
  const sheetId = ZONING_HEIGHT_SHEET;
  const note = (id: string, x: number, y: number, width: number, size: number, text: string, bold = false): Command => ({
    type: "create_text_note", itemId: "c137-" + id, ownerId: sheetId, at: { x, y }, width, textSize: size, paragraphs: [{ runs: [{ text, bold }] }],
  });
  const commands: Command[] = [
    { type: "create_sheet", sheetId, number: "C-137", name: "ZONING ENVELOPE HEIGHT AND MASSING", discipline: "civil", group: "Civil", sortOrder: 137 },
    note("title", 45, 42, 740, 6, "LOT M-1   /   The buildable footprint up to the height cap, and two massing options against it", true),
    note("scope", 45, 60, 740, 3.2, "The footprint comes from a setback per lot edge (front, side, rear, side, from the south edge). The 75 ft cap is measured from the top of each option's lowest floor, as the control states; the envelope solid is the footprint from there up to the cap. Each block checks the option's highest slab against the cap again every time the sheet draws or prints."),
    {
      type: "create_view", viewId: "view-c137", name: "Option C against the cap, 3D", viewType: "three_d", crop: { min: P(-10, -10), max: P(210, 130) },
      props: { scale: 400, discipline: "architecture", groupDisplay: { "massing-opt-tower": "show" } },
    },
    { type: "set_3d_crop_box", viewId: "view-c137", box: { center: { ...P(100, 60), z: 45 * FT }, halfSize: { x: 105 * FT, y: 65 * FT, z: 50 * FT }, rotationDeg: 0 } },
  ];
  OPTIONS.forEach((o, i) => {
    const block = zoningEnvelopeSheetOptions(showcaseZoningHeightInput(o.group));
    commands.push({
      type: "add_field_block", itemId: ZONING_HEIGHT_BLOCKS[o.key], sheetId, at: { x: 45 + i * 200, y: 84 }, textSize: 1.8,
      block: {
        template: "Zoning envelope with height", title: `${o.name} (LIVE FROM THE LOT AND ITS SLABS)`,
        subjectId: block.subjectId, calc: { template: ZONING_ENVELOPE_SHEET_ID, options: { ...block.options, display: "model" } },
      },
    });
  });
  commands.push(
    { type: "place_viewport", viewportId: "vp-c137", sheetId, viewId: "view-c137", center: { x: 620, y: 200 }, scale: 400, title: "none" },
    note("view-label", 552, 268, 160, 3.2, "OPTION C, 3D: the tower rises past the 75 ft cap.", true),
    note("replay", 45, 300, 740, 3.2, "Made-up zoning figures for the Showcase. Run the zoning-envelope-height example (civil.zoningEnvelope with a height cap and a massing group) to read the same envelope from a script."),
  );
  return commands;
}
