/**
 * Fixture tags read from a plumbing plan and placed as fixtures.
 *
 * A synthetic vector PDF plumbing plan of a 4 x 3 m toilet room, at 1:50,
 * is linked onto Level 1. Its text carries four fixture tags (WC-1, WC-2,
 * LAV-1, SK-1) and a floor drain tag, FD-1, that this script does not ask
 * for. `documents.readDrawingTags` reads the tags asked for, with where each
 * sits in the model and how many times each mark appears. The script then
 * places one fixture per tag, with the tag as its mark.
 *
 * Which type each prefix means is the plan's fixture schedule, so it is
 * written here, not guessed. A fixture lands where its tag's text sits: the
 * read does not look for the fixture's symbol yet.
 *
 * Run with `bim_run_script` or `npm run example -- plumbing-plan-tags`.
 */
import { defineScript, building, documents, equipment, units } from "@permitzip/bim-script";

/** Model millimetres per PDF point at 1:50. */
const MM_PER_PT = (25.4 / 72) * 50;
/** A plan point in millimetres, as a PDF point on the sheet (the plan's corner 100 pt in from the sheet's). */
const pt = (xMm: number, yMm: number) => ({ x: 100 + xMm / MM_PER_PT, y: 100 + yMm / MM_PER_PT });
const line = (a: readonly [number, number], b: readonly [number, number]) => {
  const p = pt(a[0], a[1]);
  const q = pt(b[0], b[1]);
  return { x1: p.x, y1: p.y, x2: q.x, y2: q.y, layer: "PDF-VECTOR" };
};
const box = (x: number, y: number, w: number, h: number) => [
  line([x, y], [x + w, y]),
  line([x + w, y], [x + w, y + h]),
  line([x + w, y + h], [x, y + h]),
  line([x, y + h], [x, y]),
];
const text = (s: string, xMm: number, yMm: number) => ({ ...pt(xMm, yMm), text: s, height: 7, layer: "PDF-TEXT" });

/** The fixture schedule: what each tag prefix on this plan is. */
const SCHEDULE: Readonly<Record<string, string>> = {
  WC: "builtin:plumbing-wc-flush-tank@1",
  LAV: "builtin:plumbing-lavatory@1",
  SK: "builtin:plumbing-sink-1@1",
};

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["drawing_underlay", "part_type"] },
  notes: { publicNote: "Read four fixture tags from a linked plumbing plan and placed a fixture at each." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const plan = documents.linkCad(ctx, {
      name: "P-101 Plumbing Plan.pdf",
      format: "pdf",
      page: 1,
      host: { kind: "level", level },
      paperScale: "1:50",
      vectors: {
        layers: [{ name: "PDF-VECTOR" }, { name: "PDF-TEXT" }],
        segments: [
          ...box(0, 0, 4000, 3000), // the room
          ...box(400, 2300, 400, 700), // WC-1
          ...box(1400, 2300, 400, 700), // WC-2
          ...box(2800, 2550, 500, 450), // LAV-1
          ...box(3300, 300, 600, 500), // SK-1
          ...box(1950, 1450, 100, 100), // the floor drain
        ],
        texts: [
          text("WC-1", 600, 2100),
          text("WC-2", 1600, 2100),
          text("LAV-1", 3050, 2350),
          text("SK-1", 3600, 1000),
          text("FD-1", 2000, 1300),
          text("TOILET 101", 1500, 700),
        ],
      },
    });

    const read = documents.readDrawingTags(ctx, plan, { prefixes: Object.keys(SCHEDULE) });
    const placed = read.tags.map((tag) => {
      const type = SCHEDULE[tag.prefix];
      if (!type) throw new Error(`No schedule type for ${tag.mark}.`);
      return equipment.place(ctx, { level: read.levelId, type, at: tag.at, mark: tag.mark }).id;
    });

    ctx.label("Place fixtures from the tags on a plumbing plan");
    ctx.report("Fixture tags read", { counts: read.counts, placed: placed.length, notes: read.notes });
  },
});
