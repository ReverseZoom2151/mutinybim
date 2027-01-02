// SPDX-License-Identifier: Apache-2.0
import { builtinPartType, type Command, type ModelState } from "@permitzip/bim-kernel";
import { showcaseTable } from "./showcase-table";

/**
 * M-159 (#5289): four supply diffusers and the runs leaving two VAV boxes,
 * each box taking two. `mechanical.proposeTerminalFeeds` proposes which run
 * each diffuser branches from at least total square-run distance, and the
 * diffusers are connected that way. The sheet's test asks the kit again in
 * this model and holds the table and the connections to its answer.
 * Synthetic, far outside the campus and hidden in every other view. Mirrors
 * the terminal-feeds example.
 */
const FT = 304.8;
const X0 = 590_000;
const Y0 = 275_000;
const at = (xFt: number, yFt: number) => ({ x: X0 + Math.round(xFt * FT), y: Y0 + Math.round(yFt * FT) });

export const TERMINAL_FEEDS_GROUP = "group-m159-terminal-feeds";
export const TERMINAL_FEEDS_SHEET = "sheet-m159";
export const TERMINAL_FEEDS_TABLE = "note-m159-pairs";
export const TERMINAL_FEEDS_NOTE = "note-m159-basis";
const PLAN = "view-m159-plan";
const DIFFUSER = "builtin:supply-diffuser-24@1";

/** The runs leaving VAV-1 and VAV-2: each one straight segment, 20 ft long. */
export const TERMINAL_FEEDS = ["m159-vav-1-s1", "m159-vav-2-s1"] as const;
export const TERMINAL_FEEDS_DIFFUSERS = ["m159-sd-1", "m159-sd-2", "m159-sd-3", "m159-sd-4"] as const;
/** What was asked, for the sheet's test to ask again. */
export const TERMINAL_FEEDS_ASK = { capacity: 2, cost: "rectilinear", cfm: 150 } as const;
const DIFFUSER_X_FT = [14, 13, -4, -6] as const;

/** The rows as printed: what the kit answers in this model, and what nearest-first would do. */
export const TERMINAL_FEEDS_ROWS = [
  { mark: "SD-1", feed: "VAV-2", ft: "16.0", nearest: "VAV-1", nearestFt: "14.0" },
  { mark: "SD-2", feed: "VAV-2", ft: "17.0", nearest: "VAV-1", nearestFt: "13.0" },
  { mark: "SD-3", feed: "VAV-1", ft: "4.0", nearest: "VAV-2", nearestFt: "34.0" },
  { mark: "SD-4", feed: "VAV-1", ft: "6.0", nearest: "VAV-2", nearestFt: "36.0" },
] as const;
export const TERMINAL_FEEDS_TOTALS = { proposed: "43.0", nearestFirst: "97.0" } as const;

/** The two runs, the diffusers, and the connections as proposed. */
export function showcaseTerminalFeeds(model: ModelState): readonly Command[] {
  const diffuser = builtinPartType(DIFFUSER);
  if (!diffuser) throw new Error("The starter library has no 24 in. supply diffuser.");
  const run = (n: 1 | 2, xFt: number): Command => ({
    type: "route_run", idPrefix: `m159-vav-${n}`, levelId: "L1", domain: "duct",
    size: { shape: "rect", width: Math.round(12 * 25.4), height: Math.round(10 * 25.4) }, elevationMm: Math.round(10.5 * FT),
    system: { id: `sys-m159-sa-${n}`, kind: "supply_air", name: `VAV-${n} supply (M-159 demo)` },
    points: [at(xFt, 0), at(xFt, 20)],
  });
  const byFeed = (feed: string) => TERMINAL_FEEDS_DIFFUSERS.filter((_, i) => `VAV-${feed === TERMINAL_FEEDS[0] ? 1 : 2}` === TERMINAL_FEEDS_ROWS[i]?.feed);
  return [
    run(1, 0),
    run(2, 30),
    ...TERMINAL_FEEDS_DIFFUSERS.map((partId, i): Command => ({
      type: "place_part", partId, typeId: DIFFUSER,
      ...(i === 0 && !model.elements[DIFFUSER] ? { partType: diffuser.definition } : {}),
      levelId: "L1", position: at(DIFFUSER_X_FT[i] ?? 0, i % 2 ? 14 : 6), offsetMm: Math.round(9 * FT), mark: `SD-${i + 1}`,
      values: { airflow: TERMINAL_FEEDS_ASK.cfm },
    })),
    // The proposal's `apply`, one connectDiffusers per run, as commands.
    ...TERMINAL_FEEDS.map((into, n): Command => ({
      type: "connect_into", from: byFeed(into).map((elementId) => ({ elementId, port: "neck" })), into, idPrefix: `m159-diff-${n + 1}`,
    })),
  ];
}

/** The group, plan, sheet, table and note. Run after `showcaseTerminalFeeds`. */
export function showcaseTerminalFeedsSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((el) => el.id.startsWith("m159-")).map((el) => el.id);
  const lines = [
    "MECHANICAL.PROPOSETERMINALFEEDS SERVES AS MANY DIFFUSERS AS IT CAN, THEN FINDS THE LEAST TOTAL DISTANCE (HUNGARIAN METHOD).",
    "DISTANCE IS |DX| + |DY| IN PLAN FROM EACH DIFFUSER TO THE NEAREST POINT OF THE RUN. TWO DIFFUSERS PER BOX IS AN EXAMPLE INPUT.",
    "NEAREST-FIRST TAKES SD-1 TO SD-4 IN TURN, EACH TO THE NEAREST BOX WITH ROOM LEFT, AND SENDS SD-3 AND SD-4 THE LONG WAY.",
    "A PROPOSAL ONLY: THE DIFFUSERS WERE CONNECTED BY MECHANICAL.CONNECTDIFFUSERS AFTER IT. CAPACITY IS A COUNT, NOT AIRFLOW.",
    "DUCT SIZES, PRESSURE, CLEARANCES AND CODE RULES ARE NOT CHECKED.",
  ];
  return [
    { type: "create_group", groupId: TERMINAL_FEEDS_GROUP, name: "M-159 Terminal feeds", description: "Four diffusers on the runs leaving two VAV boxes. Shown only on M-159.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: TERMINAL_FEEDS_GROUP },
    {
      type: "create_view", viewId: PLAN, name: "Diffusers on two VAV box runs", viewType: "floor_plan", crop: { min: at(-10, -3), max: at(34, 23) },
      props: { level: "Level 1", discipline: "mechanical", scale: 48, groupDisplay: { [TERMINAL_FEEDS_GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: TERMINAL_FEEDS_SHEET, number: "M-159", name: "TERMINAL FEEDS PROPOSED", discipline: "mechanical", group: "Mechanical", sortOrder: 459 },
    { type: "place_viewport", viewportId: "vp-m159-plan", sheetId: TERMINAL_FEEDS_SHEET, viewId: PLAN, center: { x: 610, y: 330 } },
    showcaseTable(TERMINAL_FEEDS_SHEET, TERMINAL_FEEDS_TABLE, 5, 45, 45, 380, "FOUR DIFFUSERS, TWO VAV BOXES, TWO PER BOX", [
      "Diffuser | Proposed feed | Distance (ft) | Nearest-first feed | Distance (ft)",
      ...TERMINAL_FEEDS_ROWS.map((r) => `${r.mark} | ${r.feed} | ${r.ft} | ${r.nearest} | ${r.nearestFt}`),
      `Total | | ${TERMINAL_FEEDS_TOTALS.proposed} | | ${TERMINAL_FEEDS_TOTALS.nearestFirst}`,
    ]),
    {
      type: "create_text_note", itemId: TERMINAL_FEEDS_NOTE, ownerId: TERMINAL_FEEDS_SHEET, at: { x: 45, y: 125 }, width: 380, textSize: 3.2,
      paragraphs: [{ runs: [{ text: "BASIS AND LIMITS", bold: true }] }, ...lines.map((text, i) => ({ runs: [{ text: `${i + 1}. ${text}` }] }))],
    },
  ];
}
