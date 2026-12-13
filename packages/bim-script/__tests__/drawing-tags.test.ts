/** @jest-environment node */
/**
 * Idea bank #50, first step: fixture tags read from a synthetic plumbing plan
 * (a vector PDF linked at 1:50) into placed fixtures, each with its mark.
 */
import { DEFAULT_SETTINGS, UNDERLAYS_CAD_3D_FEATURE, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { building, defineScript, documents, equipment, runScript, sliceModel, units, type ScriptContext, type DrawingTagRead } from "../src";

const MM_PER_PT = (25.4 / 72) * 50;
const pt = (mm: number) => mm / MM_PER_PT;

/** A 4 x 3 m toilet room drawn in PDF points at 1:50, with four fixture tags, a floor drain tag and a room name. */
const PLAN = {
  layers: [{ name: "PDF-VECTOR" }, { name: "PDF-TEXT" }, { name: "PDF-NOTES" }],
  segments: [
    { x1: 0, y1: 0, x2: pt(4000), y2: 0, layer: "PDF-VECTOR" },
    { x1: pt(4000), y1: 0, x2: pt(4000), y2: pt(3000), layer: "PDF-VECTOR" },
    { x1: pt(4000), y1: pt(3000), x2: 0, y2: pt(3000), layer: "PDF-VECTOR" },
    { x1: 0, y1: pt(3000), x2: 0, y2: 0, layer: "PDF-VECTOR" },
  ],
  texts: [
    { x: pt(1600), y: pt(2100), text: "WC-2", height: 7, layer: "PDF-TEXT" },
    { x: pt(600), y: pt(2100), text: "WC-1", height: 7, layer: "PDF-TEXT" },
    { x: pt(3050), y: pt(2350), text: "lav 1", height: 7, layer: "PDF-TEXT" },
    { x: pt(3600), y: pt(1000), text: "SK-1", height: 7, layer: "PDF-TEXT" },
    { x: pt(2000), y: pt(1300), text: "FD-1", height: 7, layer: "PDF-TEXT" },
    { x: pt(1500), y: pt(700), text: "TOILET 101", height: 9, layer: "PDF-TEXT" },
    { x: pt(200), y: pt(200), text: "WC-9", height: 7, layer: "PDF-NOTES" },
  ],
};

const TYPES: Readonly<Record<string, string>> = {
  WC: "builtin:plumbing-wc-flush-tank@1",
  LAV: "builtin:plumbing-lavatory@1",
  SK: "builtin:plumbing-sink-1@1",
};

const emptyModel = (): ModelState => ({ modelId: "plan-tags", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(body: (ctx: ScriptContext, underlayId: string) => void, link: { modelAt?: { x: Measure; y: Measure }; rotationDeg?: number; paperScale?: string } = {}) {
  const model = emptyModel();
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["drawing_underlay", "part_type"] },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      const id = documents.linkCad(ctx, {
        id: "p101",
        name: "P-101 Plumbing Plan.pdf",
        format: "pdf",
        host: { kind: "level", level },
        vectors: PLAN,
        paperScale: link.paperScale ?? "1:50",
        ...(link.modelAt ? { modelAt: link.modelAt } : {}),
        ...(link.rotationDeg !== undefined ? { rotationDeg: link.rotationDeg } : {}),
      });
      body(ctx, id);
    },
  });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [UNDERLAYS_CAD_3D_FEATURE]), values: {}, scriptHash: "sha256:plan-tags" });
}

const mmOf = (m: Measure) => measureIn(m, "mm");

describe("documents.readDrawingTags", () => {
  it("reads four fixture tags from a 1:50 plumbing plan into placed fixtures with their marks", async () => {
    let read: DrawingTagRead | undefined;
    const out = await run((ctx, id) => {
      read = documents.readDrawingTags(ctx, id, { prefixes: ["WC", "LAV", "SK"], layers: ["PDF-TEXT"] });
      for (const tag of read.tags) equipment.place(ctx, { level: read.levelId, type: TYPES[tag.prefix]!, at: tag.at, mark: tag.mark });
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits" || !read) throw new Error("expected edits and a read");

    expect(read.underlayId).toBe("p101");
    expect(read.levelId).toBe("L1");
    expect(read.sourceUnit).toBe("pdf-point");
    expect(read.tags.map((t) => [t.mark, t.prefix, t.text, t.layer, t.locatedBy])).toEqual([
      ["LAV-1", "LAV", "lav 1", "PDF-TEXT", "tag_text"],
      ["SK-1", "SK", "SK-1", "PDF-TEXT", "tag_text"],
      ["WC-1", "WC", "WC-1", "PDF-TEXT", "tag_text"],
      ["WC-2", "WC", "WC-2", "PDF-TEXT", "tag_text"],
    ]);
    const at = Object.fromEntries(read.tags.map((t) => [t.mark, [mmOf(t.at.x), mmOf(t.at.y)]]));
    expect(at).toEqual({ "LAV-1": [3050, 2350], "SK-1": [3600, 1000], "WC-1": [600, 2100], "WC-2": [1600, 2100] });
    expect(read.counts).toEqual([
      { mark: "LAV-1", count: 1 },
      { mark: "SK-1", count: 1 },
      { mark: "WC-1", count: 1 },
      { mark: "WC-2", count: 1 },
    ]);
    // FD-1 looks like a tag but was not asked for: reported, never counted. WC-9 is on a layer not read.
    expect(read.notes).toEqual(['1 tag with the prefix FD (FD-1) was not read. Add "FD" to prefixes to read it.']);

    const placed = out.batches.flatMap((b) => b.commands).filter((c) => c.type === "place_part");
    expect(placed).toHaveLength(4);
    const byMark = Object.fromEntries(
      placed.map((c) => {
        const p = c as unknown as { mark?: string; typeId: string; levelId: string; position: { x: number; y: number } };
        return [p.mark, { type: p.typeId, level: p.levelId, x: p.position.x, y: p.position.y }];
      }),
    );
    expect(byMark).toEqual({
      "WC-1": { type: TYPES.WC, level: "L1", x: 600, y: 2100 },
      "WC-2": { type: TYPES.WC, level: "L1", x: 1600, y: 2100 },
      "LAV-1": { type: TYPES.LAV, level: "L1", x: 3050, y: 2350 },
      "SK-1": { type: TYPES.SK, level: "L1", x: 3600, y: 1000 },
    });
  });

  it("puts each tag where the drawing's placement puts it, moved and turned", async () => {
    let read: DrawingTagRead | undefined;
    await run(
      (ctx, id) => {
        expect(id).toBe("p101");
        read = documents.readDrawingTags(ctx, "p-101 plumbing plan.pdf", { prefixes: ["sk"] });
      },
      { modelAt: { x: units.mm(10_000), y: units.mm(5_000) }, rotationDeg: 90 },
    );
    if (!read) throw new Error("expected a read");
    // (3600, 1000) turned a quarter counter-clockwise about the plan's origin, then moved to (10000, 5000).
    expect(read.tags.map((t) => [t.mark, mmOf(t.at.x), mmOf(t.at.y)])).toEqual([["SK-1", 9000, 8600]]);
    expect(read.notes).toEqual([
      '1 tag with the prefix FD (FD-1) was not read. Add "FD" to prefixes to read it.',
      '3 tags with the prefix WC (WC-1, WC-2, WC-9) were not read. Add "WC" to prefixes to read them.',
    ]);
  });

  it("counts a mark each time the plan shows it, and says when a prefix asked for is not on the plan", async () => {
    let read: DrawingTagRead | undefined;
    await run((ctx, id) => {
      read = documents.readDrawingTags(ctx, id, { prefixes: ["WC", "SH"] });
    });
    if (!read) throw new Error("expected a read");
    // Every layer is read when none are named: WC-9 on the notes layer counts too.
    expect(read.counts).toEqual([
      { mark: "WC-1", count: 1 },
      { mark: "WC-2", count: 1 },
      { mark: "WC-9", count: 1 },
    ]);
    expect(read.notes[0]).toBe('No SH tags were read on "P-101 Plumbing Plan.pdf". Check the prefix as drawn, or the layers read.');
  });

  it("refuses a drawing with no scale, a layer it does not have, and a prefix that is not letters", async () => {
    const unscaled = (ctx: ScriptContext) => {
      // Placed in the editor and never given a scale: linkCad always gives one, so place it directly.
      ctx.edit({ type: "place_underlay", underlayId: "raw", levelId: "L1", source: { format: "pdf", provider: "local.cad", ref: "raw.pdf", name: "Raw.pdf", page: 1 },
        vectors: { layers: [{ name: "PDF-TEXT" }], segments: [[0, 0, 10, 0, 0]], texts: [{ x: 1, y: 1, text: "WC-1", height: 7, layerIndex: 0 }], bounds: { minX: 0, minY: 0, maxX: 10, maxY: 1 } } });
      return documents.readDrawingTags(ctx, "raw", { prefixes: ["WC"] });
    };
    await expect(run((ctx) => void unscaled(ctx))).rejects.toThrow(/"Raw.pdf" has no scale yet/);
    await expect(run((ctx, id) => void documents.readDrawingTags(ctx, id, { prefixes: ["WC"], layers: ["P-FIXT"] }))).rejects.toThrow(/has no layer "P-FIXT"/);
    await expect(run((ctx, id) => void documents.readDrawingTags(ctx, id, { prefixes: ["WC-"] }))).rejects.toThrow(/not a tag prefix/);
    await expect(run((ctx) => void documents.readDrawingTags(ctx, "M-101", { prefixes: ["WC"] }))).rejects.toThrow(/no linked drawing is called "M-101"/);
  });
});
