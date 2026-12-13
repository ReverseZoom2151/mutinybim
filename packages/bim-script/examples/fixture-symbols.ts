/**
 * A sink and a locker bank told apart on an architectural sheet.
 *
 * A synthetic vector PDF of a staff room at 1:50, sheet A-102, is linked
 * onto Level 1. On its fixture layer are a double-bowl kitchen sink (an
 * outline with two bowls, a drain circle in each) and a bank of six lockers
 * (an outline split into six equal leaves). Read by eye, the sink's two bowls
 * look like leaves too. `plumbing.readFixtureSymbols` reads the drains, so
 * the sink is a sink with two bowls and the lockers are a locker bank.
 *
 * The script places the sink as a two-compartment sink, a plumbing fixture
 * that exports as `IfcSanitaryTerminal` (SINK), not as furniture. The locker
 * bank is reported for the furniture count; the starter library has no
 * locker type to place.
 *
 * Run with `bim_run_script` or `npm run example -- fixture-symbols`.
 */
import { defineScript, building, documents, equipment, plumbing, units } from "@permitzip/bim-script";

/** Model millimetres per PDF point at 1:50. */
const MM_PER_PT = (25.4 / 72) * 50;
/** A plan point in millimetres, as a PDF point on the sheet (the plan's corner 100 pt in from the sheet's). */
const pt = (xMm: number, yMm: number) => ({ x: 100 + xMm / MM_PER_PT, y: 100 + yMm / MM_PER_PT });
const line = (layer: string, a: readonly [number, number], b: readonly [number, number]) => {
  const p = pt(a[0], a[1]);
  const q = pt(b[0], b[1]);
  return { x1: p.x, y1: p.y, x2: q.x, y2: q.y, layer };
};
const box = (layer: string, x: number, y: number, w: number, h: number) => [
  line(layer, [x, y], [x + w, y]),
  line(layer, [x + w, y], [x + w, y + h]),
  line(layer, [x + w, y + h], [x, y + h]),
  line(layer, [x, y + h], [x, y]),
];
/** A circle the way a PDF reader hands it over: sixteen short connected lines. */
const circle = (layer: string, cx: number, cy: number, r: number) =>
  Array.from({ length: 16 }, (_, i) => {
    const a = (i * Math.PI) / 8;
    const b = ((i + 1) * Math.PI) / 8;
    return line(layer, [cx + r * Math.cos(a), cy + r * Math.sin(a)], [cx + r * Math.cos(b), cy + r * Math.sin(b)]);
  });

const FIXT = "A-FIXT";

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["drawing_underlay", "part_type"] },
  notes: { publicNote: "Read a sink and a locker bank from a linked architectural sheet, and placed the sink as a plumbing fixture." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const sheet = documents.linkCad(ctx, {
      name: "A-102 Staff Room.pdf",
      format: "pdf",
      page: 1,
      host: { kind: "level", level },
      paperScale: "1:50",
      vectors: {
        layers: [{ name: "A-WALL" }, { name: FIXT }],
        segments: [
          ...box("A-WALL", 0, 0, 6000, 4000), // the room
          // Double-bowl kitchen sink: the counter outline, two bowls, a drain in each.
          ...box(FIXT, 1000, 200, 1200, 600),
          ...box(FIXT, 1060, 300, 500, 400),
          ...box(FIXT, 1640, 300, 500, 400),
          ...circle(FIXT, 1310, 500, 30),
          ...circle(FIXT, 1890, 500, 30),
          // Six lockers, 300 mm wide and 450 mm deep, drawn as one outline split by five lines.
          ...box(FIXT, 3000, 3400, 1800, 450),
          ...[1, 2, 3, 4, 5].map((n) => line(FIXT, [3000 + 300 * n, 3400], [3000 + 300 * n, 3850])),
        ],
      },
    });

    const read = plumbing.readFixtureSymbols(ctx, sheet, { layers: [FIXT] });
    const sinks = read.symbols.filter((s) => s.kind === "sink");
    sinks.forEach((s, n) => {
      const type = `builtin:plumbing-sink-${s.bowls}@1`;
      equipment.place(ctx, { level: read.levelId, type, at: s.at, rotationDeg: s.rotationDeg, mark: `SK-${n + 1}` });
    });

    ctx.label("Tell a sink from a locker bank on an architectural sheet");
    ctx.report("Fixture symbols read", {
      sinks: sinks.map((s) => ({ bowls: s.bowls, evidence: s.evidence })),
      lockerBanks: read.symbols.filter((s) => s.kind === "locker_bank").map((s) => ({ leaves: s.leaves, evidence: s.evidence })),
      notes: read.notes,
    });
  },
});
