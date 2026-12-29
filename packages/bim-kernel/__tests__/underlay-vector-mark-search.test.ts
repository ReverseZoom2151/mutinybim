// SPDX-License-Identifier: Apache-2.0
import { findUnderlayVectorMarks, findVectorMarks, MAX_VECTOR_MARK_COPIES, type ModelState, type UnderlayVectorSegment } from "../src";

type Pt = readonly [number, number];
const chain = (pts: readonly Pt[], layer = 0): UnderlayVectorSegment[] =>
  pts.slice(1).map((b, i) => [pts[i]![0], pts[i]![1], b[0], b[1], layer] as const);
/** An L with a slanted tail, so no turn or mirror maps it onto itself. */
const MARK: readonly Pt[] = [[0, 0], [20, 0], [20, 12], [30, 21]];
const at = (dx: number, dy: number, f: (p: Pt) => Pt = (p) => p) => MARK.map((p) => { const q = f(p); return [q[0] + dx, q[1] + dy] as const; });

// Three segments a mark. 0-2 exemplar.
const PAGE: UnderlayVectorSegment[] = [
  ...chain(MARK), // 0-2 exemplar
  ...chain(at(100, 0)), // 3-5 moved
  ...chain(at(200, 0, ([x, y]) => [-y, x])), // 6-8 turned 90°
  ...chain(at(300, 0, ([x, y]) => [-x, y])), // 9-11 mirrored
  ...chain([[0, 100], [20, 100], [20, 113], [30, 121]]), // 12-14 outline changed
  ...chain(at(100, 100)), [130, 121, 150, 140, 0], // 15-17 moved, 18 a leader drawn onto it
  ...chain(at(200, 100), 1), // 19-21 moved, but on another layer
  ...chain(at(300, 100)), // 22-24 moved
];
const page = { layers: [{ name: "SYMBOL" }, { name: "OTHER" }], segments: PAGE, bounds: { minX: 0, minY: 0, maxX: 400, maxY: 200 } };
const find = (spec: Partial<Parameters<typeof findVectorMarks>[1]> = {}) => findVectorMarks(page, { exemplar: [0, 1, 2], ...spec });
const searched = (spec: Partial<Parameters<typeof findVectorMarks>[1]> = {}) => {
  const r = find(spec);
  if (r.status !== "searched") throw new Error(r.reason);
  return r;
};

describe("findVectorMarks", () => {
  it("lists every copy on the exemplar's layer in reading order, and what it left out", () => {
    const r = searched();
    expect(r.copies.map((c) => c.segments)).toEqual([[22, 23, 24], [3, 4, 5]]);
    expect(r.copies[1]).toMatchObject({ transform: "exact", at: { x: 115, y: 10.5 }, bounds: { minX: 100, minY: 0, maxX: 130, maxY: 21 } });
    expect(r.needsOptIn.map((c) => [c.segments[0], c.transform])).toEqual([[6, "quarter_turn"], [9, "mirror"]]);
    expect(r).toMatchObject({ layer: "SYMBOL", corners: 4, closed: false, checked: 5, notCopies: 1, otherShapes: 1, crossingRegion: 0, truncated: false });
    expect(r.reason).toBe("2 copies of the exemplar on the page; 2 more count only with an opt-in.");
  });

  it("counts a transformed copy only when the script allows it", () => {
    const r = searched({ allow: ["quarter_turn", "mirror"] });
    expect(r.copies.map((c) => c.segments[0])).toEqual([22, 6, 3, 9]);
    expect(r.needsOptIn).toEqual([]);
  });

  it("searches only marks wholly inside a region, and counts those crossing its edge", () => {
    const r = searched({ region: { minX: 90, minY: -5, maxX: 210, maxY: 50 } });
    expect(r.copies.map((c) => c.segments)).toEqual([[3, 4, 5]]);
    expect(r.needsOptIn.map((c) => c.segments[0])).toEqual([6]);
    expect(r.crossingRegion).toBe(0);
    const edge = searched({ region: { minX: 110, minY: -5, maxX: 400, maxY: 50 } });
    expect(edge.copies).toEqual([]);
    expect(edge.crossingRegion).toBe(1);
    expect(edge.reason).toMatch(/^0 copies of the exemplar in the region; 2 more/);
  });

  it("refuses a bad exemplar or region rather than reporting no copies", () => {
    expect(find({ exemplar: [0] })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/2 to 16/) });
    expect(find({ exemplar: [0, 19] })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/more than one layer/) });
    expect(find({ region: { minX: 10, minY: 0, maxX: 5, maxY: 10 } })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/empty/) });
    expect(find({ region: { minX: Number.NaN, minY: 0, maxX: 5, maxY: 10 } })).toMatchObject({ status: "unavailable" });
  });

  it("stops listing at the cap and says so", () => {
    const many = Array.from({ length: MAX_VECTOR_MARK_COPIES + 1 }, (_, i) => chain(at((i % 100) * 40, 40 + Math.floor(i / 100) * 40))).flat();
    const r = findVectorMarks({ ...page, segments: [...PAGE.slice(0, 3), ...many] }, { exemplar: [0, 1, 2] });
    expect(r).toMatchObject({ status: "searched", truncated: true });
    if (r.status === "searched") expect(r.copies).toHaveLength(MAX_VECTOR_MARK_COPIES);
  });
});

function model(extra: Record<string, unknown> = {}, format = "pdf", withLevel = true): Pick<ModelState, "elements"> {
  const u = {
    id: "u", kind: "drawing_underlay", levelId: "L1",
    source: { format, provider: "test", ref: "marks.pdf", page: 1, name: "marks.pdf" },
    vectors: page,
    ...extra,
  };
  const level = { id: "L1", kind: "level", name: "Level 1", elevationMm: 3000 };
  return { elements: { u, ...(withLevel ? { L1: level } : {}) } } as unknown as Pick<ModelState, "elements">;
}
const cal = { calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 1000, y: 2000 }, mmPerUnit: 10, rotationDeg: 0 } };

describe("findUnderlayVectorMarks", () => {
  it("gives model positions for a calibrated drawing whose level was read", () => {
    const r = findUnderlayVectorMarks(model(cal), { underlayId: "u", exemplar: [0, 1, 2] });
    expect(r.status === "searched" && r.copies[1]?.modelAt).toEqual({ x: 2150, y: 2105, z: 3000 });
    expect(r).not.toHaveProperty("modelNote");
  });

  it("gives page positions only, and says why, when the drawing isn't calibrated or its level wasn't read", () => {
    const loose = findUnderlayVectorMarks(model(), { underlayId: "u", exemplar: [0, 1, 2] });
    expect(loose).toMatchObject({ status: "searched", modelNote: expect.stringMatching(/isn't calibrated/) });
    expect(loose.status === "searched" && loose.copies[0]?.modelAt).toBeUndefined();
    const noLevel = findUnderlayVectorMarks(model(cal, "pdf", false), { underlayId: "u", exemplar: [0, 1, 2] });
    expect(noLevel).toMatchObject({ status: "searched", modelNote: expect.stringMatching(/reads\.levels/) });
  });

  it("reports a raster or non-PDF drawing, or one with no vectors, as unavailable", () => {
    expect(findUnderlayVectorMarks(model({}, "image"), { underlayId: "u", exemplar: [0, 1, 2] })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/image/) });
    expect(findUnderlayVectorMarks(model({}, "dxf"), { underlayId: "u", exemplar: [0, 1, 2] })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/DXF/) });
    expect(findUnderlayVectorMarks(model({ vectors: undefined }), { underlayId: "u", exemplar: [0, 1, 2] })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/no stored vector/) });
    expect(findUnderlayVectorMarks(model(), { underlayId: "nope", exemplar: [0, 1, 2] })).toMatchObject({ status: "unavailable" });
  });
});
