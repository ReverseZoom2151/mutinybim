// SPDX-License-Identifier: Apache-2.0
import { quantityDeltasBetween, type BimElement, type Command, type ModelState, type QuantityDeltaEvidence } from "@permitzip/bim-kernel";
import { showcaseTable } from "./showcase-table";

/**
 * G-935: what changed, in quantities, between two issues of the set (#2274).
 * Issue 1 is the site before the storm network; Issue 2 is the model as built.
 * The lines are worked at seed time by the kernel measure the
 * `cost.versionDelta` read runs on a model server's saved versions (the
 * version-delta example). Quantities only: no amounts print, money stays in
 * each party's own book.
 */
export const VERSION_DELTA_SHEET = "sheet-g935-version-change";
export const VERSION_DELTA_ISSUES = { from: "Issue 1 (site, before storm)", to: "Issue 2 (storm network)" } as const;
/** The storm structures and pipes Issue 2 adds (C-101). */
export const VERSION_DELTA_STORM = ["ci-1", "ci-2", "smh-1", "of-1", "st-101-s1", "st-102-s1", "st-103-s1"] as const;

/** The quantity lines between the two issues, with the elements behind each. */
export function showcaseVersionDelta(model: ModelState): readonly QuantityDeltaEvidence[] {
  const changed = VERSION_DELTA_STORM.filter((id) => model.elements[id]);
  const issue1: Record<string, BimElement> = { ...model.elements };
  for (const id of changed) delete issue1[id];
  return quantityDeltasBetween(issue1, model.elements, changed, { explain: true });
}

const markOf = (model: ModelState, id: string): string => {
  const el = model.elements[id];
  return el && "mark" in el && typeof el.mark === "string" && el.mark !== "" ? el.mark : id;
};

/** Sheet G-935: the change summary table and how a script reads the same lines between saved versions. */
export function showcaseVersionDeltaSheet(model: ModelState): Command[] {
  const lines = showcaseVersionDelta(model);
  const changed = new Set(lines.flatMap((l) => l.contributors?.map((c) => c.elementId) ?? []));
  return [
    { type: "create_sheet", sheetId: VERSION_DELTA_SHEET, number: "G-935", name: "QUANTITY CHANGE BETWEEN ISSUES", discipline: "general", group: "General", sortOrder: 935, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g935-version-change", ownerId: VERSION_DELTA_SHEET, at: { x: 19, y: 21 }, width: 300, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: `QUANTITY CHANGE FROM ${VERSION_DELTA_ISSUES.from.toUpperCase()} TO ${VERSION_DELTA_ISSUES.to.toUpperCase()}`, bold: true }] },
        { runs: [{ text: `${changed.size} elements changed between the two issues. Each line is one measure of one group, with the elements behind it. Quantities only: no amounts are printed, and no price is stored in the model.` }] },
        { runs: [{ text: "Worked at model creation with the same measure a script reads between two saved versions on a model server: cost.versionDelta, declared as reads: { versionDelta: { from, to } } (the version-delta example). Pass its lines to cost.priceDelta with your own book for money." }] },
      ],
    },
    showcaseTable(VERSION_DELTA_SHEET, "note-g935-version-change-table", 2.6, 19, 70, 300, "QUANTITY CHANGE SUMMARY", [
      "Change | Measure | Elements",
      ...lines.map((l) => `${l.label} | ${l.measure === "qto.count" ? "Count" : l.measure === "qto.length" ? "Length" : l.measure} | ${(l.contributors ?? []).map((c) => markOf(model, c.elementId)).join(", ")}`),
    ]),
  ];
}
