/** @jest-environment node */
/**
 * Idea bank #49, first step: a sink and a locker bank told apart on a
 * synthetic architectural sheet (a vector PDF linked at 1:50). A double-bowl
 * sink's bowls look like locker leaves; its drain circles say it is a sink.
 */
import { DEFAULT_SETTINGS, UNDERLAYS_CAD_3D_FEATURE, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { building, defineScript, documents, plumbing, runScript, sliceModel, units, type FixtureSymbolRead, type ScriptContext } from "../src";

const MM_PER_PT = (25.4 / 72) * 50;
type Seg = { x1: number; y1: number; x2: number; y2: number; layer: string };
const line = (layer: string, a: readonly [number, number], b: readonly [number, number]): Seg => ({
  x1: a[0] / MM_PER_PT, y1: a[1] / MM_PER_PT, x2: b[0] / MM_PER_PT, y2: b[1] / MM_PER_PT, layer,
});
const box = (layer: string, x: number, y: number, w: number, h: number): Seg[] => [
  line(layer, [x, y], [x + w, y]),
  line(layer, [x + w, y], [x + w, y + h]),
  line(layer, [x + w, y + h], [x, y + h]),
  line(layer, [x, y + h], [x, y]),
];
const circle = (layer: string, cx: number, cy: number, r: number): Seg[] =>
  Array.from({ length: 16 }, (_, i) => line(layer, [cx + r * Math.cos((i * Math.PI) / 8), cy + r * Math.sin((i * Math.PI) / 8)], [cx + r * Math.cos(((i + 1) * Math.PI) / 8), cy + r * Math.sin(((i + 1) * Math.PI) / 8)]));

const F = "A-FIXT";
/** Double-bowl sink, 1200 x 600, centred on (1600, 500): two bowls, a drain in each. */
const SINK = [...box(F, 1000, 200, 1200, 600), ...box(F, 1060, 300, 500, 400), ...box(F, 1640, 300, 500, 400), ...circle(F, 1310, 500, 30), ...circle(F, 1890, 500, 30)];
/** Six lockers, 300 wide and 450 deep, centred on (3900, 3625). */
const LOCKERS = [...box(F, 3000, 3400, 1800, 450), ...[1, 2, 3, 4, 5].map((n) => line(F, [3000 + 300 * n, 3400], [3000 + 300 * n, 3850]))];
/** The room's walls: too big to be a symbol, and on another layer. */
const ROOM = box("A-WALL", 0, 0, 6000, 4000);

const emptyModel = (): ModelState => ({ modelId: "fixture-symbols", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function read(segments: Seg[], opts: { layers?: string[]; rotationDeg?: number; place?: (ctx: ScriptContext, r: FixtureSymbolRead) => void } = {}): Promise<FixtureSymbolRead> {
  let out: FixtureSymbolRead | undefined;
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["drawing_underlay", "part_type"] },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      const id = documents.linkCad(ctx, {
        id: "a102", name: "A-102 Staff Room.pdf", format: "pdf", host: { kind: "level", level }, paperScale: "1:50",
        vectors: { layers: [{ name: "A-WALL" }, { name: F }], segments },
        ...(opts.rotationDeg !== undefined ? { rotationDeg: opts.rotationDeg } : {}),
      });
      out = plumbing.readFixtureSymbols(ctx, id, opts.layers ? { layers: opts.layers } : {});
      opts.place?.(ctx, out);
    },
  });
  await runScript(script, { slice: sliceModel(emptyModel(), script.manifest.reads, [], [UNDERLAYS_CAD_3D_FEATURE]), values: {}, scriptHash: "sha256:fixture-symbols" });
  if (!out) throw new Error("expected a read");
  return out;
}

const mm = (m: Measure) => measureIn(m, "mm");
const flat = (r: FixtureSymbolRead) =>
  r.symbols.map((s) => ({ kind: s.kind, x: mm(s.at.x), y: mm(s.at.y), width: mm(s.width), depth: mm(s.depth), rotationDeg: s.rotationDeg, bowls: s.bowls, leaves: s.leaves }));

describe("plumbing.readFixtureSymbols", () => {
  it("reads the double-bowl sink as a sink and the six lockers as a locker bank", async () => {
    const r = await read([...ROOM, ...SINK, ...LOCKERS], { layers: [F] });
    expect(r.underlayId).toBe("a102");
    expect(r.levelId).toBe("L1");
    expect(flat(r)).toEqual([
      { kind: "sink", x: 1600, y: 500, width: 1200, depth: 600, rotationDeg: 0, bowls: 2, leaves: undefined },
      { kind: "locker_bank", x: 3900, y: 3625, width: 1800, depth: 450, rotationDeg: 0, bowls: undefined, leaves: 6 },
    ]);
    expect(r.symbols.map((s) => s.evidence)).toEqual(["2 drain circles inside the outline", "6 equal leaves between 5 full-depth lines, and no drain"]);
    expect(r.notes).toEqual([]);
  });

  it("keeps a sink whose bowls are split by a full-depth line a sink, not two locker leaves", async () => {
    // The misread this guards: compartments that look like leaves. The drains decide.
    const split = [...box(F, 1000, 200, 1200, 600), line(F, [1600, 200], [1600, 800]), ...circle(F, 1300, 500, 30), ...circle(F, 1900, 500, 30)];
    const r = await read(split);
    expect(flat(r)).toEqual([{ kind: "sink", x: 1600, y: 500, width: 1200, depth: 600, rotationDeg: 0, bowls: 2, leaves: undefined }]);
    expect(r.symbols[0]!.evidence).toBe("2 drain circles inside the outline, so its 2 compartments are bowls, not leaves");
  });

  it("does not guess: an outline with two leaves and no drain is noted, not read", async () => {
    const two = [...box(F, 1000, 200, 1200, 600), line(F, [1600, 200], [1600, 800])];
    const r = await read(two);
    expect(r.symbols).toEqual([]);
    expect(r.notes).toEqual([expect.stringMatching(/^A .* outline at .* was not read as a sink or a locker bank: it holds 0 drain circles and 2 equal parts\. Place it by hand if it is a fixture\.$/)]);
  });

  it("follows the sheet's placement: turned a quarter, the locker bank runs along y", async () => {
    const r = await read(LOCKERS, { rotationDeg: 90 });
    // (3900, 3625) turned a quarter counter-clockwise about the sheet's origin.
    expect(flat(r)).toEqual([{ kind: "locker_bank", x: -3625, y: 3900, width: 1800, depth: 450, rotationDeg: 90, bowls: undefined, leaves: 6 }]);
  });

  it("separates a WC, a lavatory and two sizes of crossed drain after rotation", async () => {
    const crossed = (x: number, r: number) => [
      ...box(F, x - r, -r, 2 * r, 2 * r),
      line(F, [x - r, -r], [x + r, r]), line(F, [x + r, -r], [x - r, r]),
      ...circle(F, x, 0, 30),
    ];
    const symbols = [
      ...box(F, -350, -225, 700, 450), line(F, [-170, -225], [-170, 225]),
      ...circle(F, 100, 0, 160), ...circle(F, 100, 0, 35),
      ...box(F, 700, -225, 600, 450), ...circle(F, 1000, 0, 160), ...circle(F, 1000, 0, 30),
      ...crossed(2000, 450), ...crossed(3000, 75),
    ];
    const r = await read(symbols, { rotationDeg: 31 });
    expect(r.symbols.map((s) => s.kind)).toEqual(["water_closet", "lavatory", "shower", "floor_drain"]);
    expect(r.notes).toEqual([]);
  });

  it("leaves a missing tank divider, partial tray and off-centre grate unresolved", async () => {
    const r = await read([
      ...box(F, -350, -225, 700, 450), ...circle(F, 100, 0, 160), ...circle(F, 100, 0, 35),
      ...box(F, 550, -450, 900, 900), line(F, [550, -450], [1450, 450]), ...circle(F, 1000, 0, 30),
      ...box(F, 1925, -75, 150, 150), line(F, [1925, -75], [2075, 75]),
      line(F, [2075, -75], [1925, 75]), ...circle(F, 2020, 0, 30),
    ]);
    expect(r.symbols).toEqual([]);
    expect(r.notes).toHaveLength(3);
  });

  it("refuses a layer the sheet does not have", async () => {
    await expect(read(SINK, { layers: ["P-FIXT"] })).rejects.toThrow(/has no layer "P-FIXT"/);
  });
});

it("keeps plan controls, symbols, tags and the finish join on their own PDF pages", async () => {
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["drawing_underlay", "room"] },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      const host = { kind: "level", level } as const;
      const name = "Combined.pdf";
      const table = documents.linkCad(ctx, {
        id: "finish", name, format: "pdf", host, page: 1, paperScale: "1:100",
        vectors: { layers: [{ name: F }, { name: "A-WALL" }], segments: ROOM, texts: [
          { x: 10, y: 30, text: "101", layer: F }, { x: 80, y: 30, text: "Tile", layer: F },
        ] },
      });
      // A third attachment uses the plan id as its display name. IDs win over names.
      documents.linkCad(ctx, { id: "other", name: "p101", format: "pdf", host, page: 3, paperScale: "1:100",
        vectors: { layers: [{ name: "A-WALL" }], segments: ROOM } });
      const plan = documents.linkCad(ctx, {
        id: "p101", name, format: "pdf", host, page: 2, paperScale: "1:50",
        rotationDeg: 90, modelAt: { x: units.mm(4000), y: units.mm(250) },
        vectors: { layers: [{ name: F }], segments: SINK, texts: [
          { x: 1600 / MM_PER_PT, y: 500 / MM_PER_PT, text: "SK-1", layer: F },
        ] },
      });
      const frame = {
        crop: { minX: 0, minY: 0, maxX: 200, maxY: 100 }, toleranceMm: 0.001,
        controls: [[0, 0], [3000, 0], [0, 1500]].map(([x = 0, y = 0]) =>
          ({ sheet: { x: x / MM_PER_PT, y: y / MM_PER_PT }, modelMm: { x: 4000 - y, y: 250 + x } })),
      };
      expect(documents.underlays(ctx).filter(u => u.name === name).map(u => [u.id, u.page])).toEqual([[table, 1], [plan, 2]]);
      const tags = documents.readDrawingTags(ctx, plan, { prefixes: ["SK"] });
      const symbols = plumbing.readFixtureSymbols(ctx, plan);
      const window = documents.readPlan(ctx, plan, frame);
      expect(window).toMatchObject({ underlayId: plan, page: 2, sourceUnit: "pdf-point", levelId: level });
      expect(window.labels[0]?.at.x).toBeCloseTo(3500);
      expect(window.labels[0]?.at.y).toBeCloseTo(1850);
      expect(flat(symbols)[0]).toMatchObject({ kind: "sink", x: 3500, y: 1850 });
      expect(tags.tags[0]?.at).toEqual(symbols.symbols[0]?.at);
      expect(tags.tags[0]?.mark).toBe("SK-1");
      const schedule = { edges: [0, 50, 150], minY: 0, maxY: 80, rowTolerance: 1 };
      const page = documents.readDrawingSchedule(ctx, table, schedule);
      expect(page.rows).toEqual([{ y: 30, cells: ["101", "Tile"] }]);
      const room = building.room(ctx, { level, number: "101", name: "Kitchen",
        outline: [[0, 0], [4000, 0], [4000, 3000], [0, 3000]].map(([x = 0, y = 0]) => ({ x: units.mm(x), y: units.mm(y) })) });
      const joined = building.matchSchedule(ctx, { rows: page.rows.map(r => ({ room: r.cells[0] })), key: "room", to: "room", elementIds: [room] });
      expect(joined.matched).toEqual([{ row: 1, mark: "101", elementIds: [room] }]);
      expect(() => documents.readDrawingSchedule(ctx, name, schedule)).toThrow(/Several attachments/);
      expect(() => documents.readDrawingTags(ctx, name, { prefixes: ["SK"] })).toThrow(/Several attachments/);
      expect(() => plumbing.readFixtureSymbols(ctx, name)).toThrow(/Several attachments/);
      expect(() => documents.editUnderlay(ctx, name, { opacityPct: 20 })).toThrow(/Several attachments/);
      expect(() => documents.readPlan(ctx, name, frame)).toThrow(/underlay id/);
      const wrongScale = frame.controls.map(({ sheet, modelMm }) => ({
        sheet, modelMm: { x: 4000 + 2 * (modelMm.x - 4000), y: 250 + 2 * (modelMm.y - 250) },
      }));
      expect(() => documents.readPlan(ctx, plan, { ...frame, controls: wrongScale })).toThrow(/disagrees with the linked drawing/);
    },
  });
  await runScript(script, { slice: sliceModel(emptyModel(), script.manifest.reads, [], [UNDERLAYS_CAD_3D_FEATURE]), values: {}, scriptHash: "sha256:page-scope" });
});
