// SPDX-License-Identifier: Apache-2.0
/**
 * Score a plan read against the plan's answer key, before trusting it.
 *
 * A synthetic two-room vector PDF plan at 1/2" = 1'-0" (one PDF point is 4 in.) is linked to Level 1. It has a
 * swing door in the middle wall and one planted case: the east wall is drawn as a single line. documents.readPlan
 * reads it inside a window checked on three grid points. The answer key lists what the plan was drawn as, in model
 * mm: seven walls, the door on the middle wall, and a window in the north wall that the drawing does not show.
 *
 * documents.scorePlanRead matches walls, doors and windows one to one (Hungarian method) and reports precision,
 * recall and F1 per class, endpoint error in mm and the wall overlap ratio, with the pairs and the missing and
 * extra ids. It is scored twice: as read, and with only the walls read with both faces (paired or gap_closed), so
 * the one-line wall shows up as missing. Nothing is aligned unless asked, and the offset used is in the result.
 * Nothing is placed.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server ("run this script"), or
 * `npm run example -- plan-read-score`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

// Clear of the building in the Showcase demo, and of the A-1260 sheet's own plan.
const BASE_FT = { x: 760, y: 400 };
const O = 36;
const line = (x1: number, y1: number, x2: number, y2: number) => ({ x1: O + x1, y1: O + y1, x2: O + x2, y2: O + y2, layer: "PDF" });
const ptToMm = (pt: number, baseFt: number) => units.in_(units.ft(baseFt), "mm") + units.in_(units.in(pt * 4), "mm");
const at = (sx: number, sy: number) => ({ x: ptToMm(sx, BASE_FT.x), y: ptToMm(sy, BASE_FT.y) });

// Two rooms, 48 by 36 pt each (16 by 12 ft), walls two points (8 in.) thick on centrelines x = 0, 48, 96 and y = 0, 36.
const WALLS = [
  line(-1, -1, 96, -1), line(1, 1, 47, 1), line(49, 1, 95, 1),
  line(-1, 37, 96, 37), line(1, 35, 47, 35), line(49, 35, 95, 35),
  line(-1, -1, -1, 37), line(1, 1, 1, 35),
  // The middle wall, broken from 12 to 21 pt for a 3 ft door.
  line(47, 1, 47, 12), line(49, 1, 49, 12), line(47, 21, 47, 35), line(49, 21, 49, 35),
  // East: one line on the centreline.
  line(96, -1, 96, 37),
];
// The door: hinge at (48, 12), leaf 9 pt long open to the east, quarter arc back to the strike jamb at (48, 21).
const DOOR = [
  line(48, 12, 57, 12),
  ...Array.from({ length: 8 }, (_, i) => {
    const a0 = (i * Math.PI) / 16, a1 = ((i + 1) * Math.PI) / 16;
    return line(48 + 9 * Math.cos(a0), 12 + 9 * Math.sin(a0), 48 + 9 * Math.cos(a1), 12 + 9 * Math.sin(a1));
  }),
];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["drawing_underlay"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Read a synthetic vector PDF plan and score the read against the plan's answer key." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const id = documents.linkCad(ctx, {
      name: "Two rooms (synthetic).pdf", format: "pdf", host: { kind: "level", level }, paperScale: '1/2" = 1\'-0"',
      modelAt: { x: units.ft(BASE_FT.x - O / 3), y: units.ft(BASE_FT.y - O / 3) },
      vectors: { layers: [{ name: "PDF" }], segments: [...WALLS, ...DOOR], texts: [{ x: O + 24, y: O + 18, text: "OFFICE 1", height: 1.5, layer: "PDF" }] },
    });
    const grid = (sx: number, sy: number) => ({ sheet: { x: O + sx, y: O + sy }, modelMm: at(sx, sy) });
    const read = documents.readPlan(ctx, id, {
      crop: { minX: O - 6, minY: O - 6, maxX: O + 102, maxY: O + 42 },
      controls: [grid(0, 0), grid(96, 0), grid(0, 36)],
      toleranceMm: 2,
    });

    // The answer key: what the plan was drawn as, in model mm. Ids are optional (W1, D1, WIN1... by position).
    const w = (id: string, x1: number, y1: number, x2: number, y2: number) => ({ id, start: at(x1, y1), end: at(x2, y2) });
    const answerKey = {
      walls: [
        w("S-1", 0, 0, 48, 0), w("S-2", 48, 0, 96, 0), w("N-1", 0, 36, 48, 36), w("N-2", 48, 36, 96, 36),
        w("W", 0, 0, 0, 36), w("MID", 48, 0, 48, 36), w("E", 96, 0, 96, 36),
      ],
      doors: [{ id: "D-101", hinge: at(48, 12), strike: at(48, 21), wallIndex: 5 }],
      // A window the drawing does not show: the score lists it as missing.
      windows: [{ id: "WIN-1", center: at(72, 36), wallIndex: 3 }],
    };

    const asRead = documents.scorePlanRead(ctx, read, answerKey);
    const bothFaces = { ...read, walls: read.walls.filter((x) => x.confidence === "paired" || x.confidence === "gap_closed"), doors: [], windows: [] };
    const trusted = documents.scorePlanRead(ctx, bothFaces, { walls: answerKey.walls });

    const summary = (s: typeof asRead) => ({
      alignment: s.alignment,
      walls: { precision: s.walls.precision, recall: s.walls.recall, f1: s.walls.f1, meanEndpointErrorMm: s.walls.meanEndpointErrorMm, maxEndpointErrorMm: s.walls.maxEndpointErrorMm, overlapRatio: s.walls.overlapRatio, missing: s.walls.missing, extra: s.walls.extra },
      doors: { f1: s.doors.f1, matches: s.doors.matches, missing: s.doors.missing },
      windows: { recall: s.windows.recall, missing: s.windows.missing, extra: s.windows.extra },
    });
    ctx.report("Plan read score", {
      matching: asRead.matching,
      read: { walls: read.walls.map((x) => [x.id, x.confidence]), doors: read.doors.map((d) => [d.id, d.evidence]), notes: read.notes.map((n) => n.reason) },
      asRead: summary(asRead),
      bothFacesOnly: summary(trusted),
    });
    ctx.label("Plan read scored against its answer key");
  },
});
