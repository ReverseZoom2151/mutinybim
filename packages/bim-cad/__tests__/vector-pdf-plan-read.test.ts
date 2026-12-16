/**
 * Idea bank #4, first step: read walls and doors from a one-sheet vector PDF.
 * The fixture (fixtures/one-sheet-plan.ts) is a real PDF built here and read
 * by the real PDF.js (in a child node: Jest cannot load its ES modules), then
 * through `extractPdfVectorsFromOps` and `readPlanFromVectors`.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { UnderlayVectorData } from "@permitzip/bim-kernel";
import { extractPdfVectorsFromOps, readPlanFromVectors, readRegisteredPlan, type PdfOperatorListLike, type PdfOpsTable, type PdfTextItemLike, type PlanRead } from "../src";
import { DOOR2_HINGE, DOOR2_STRIKE, DOOR2_TIP, PLAN_MM_PER_POINT, PLAN_ORIGIN_MM, buildOneSheetPlanPdf } from "./fixtures/one-sheet-plan";

const ROOT = resolve(__dirname, "../../..");

async function readFixtureSheet(): Promise<{ vectors: UnderlayVectorData; warnings: readonly string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "mutiny-plan-pdf-"));
  try {
    const file = join(dir, "one-sheet-plan.pdf");
    writeFileSync(file, await buildOneSheetPlanPdf());
    const out = execFileSync(process.execPath, [join(__dirname, "fixtures", "pdf-operator-list.mjs"), file], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
    const page = JSON.parse(out) as { OPS: PdfOpsTable; opList: PdfOperatorListLike; textItems: PdfTextItemLike[]; width: number; height: number };
    return extractPdfVectorsFromOps(page.opList, page.OPS, page.textItems, page.width, page.height);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Shift a read back to the plan's own origin, so it compares with the drawing's numbers. */
function local(read: PlanRead) {
  const p = (q: { x: number; y: number }) => ({ x: q.x - PLAN_ORIGIN_MM.x, y: q.y - PLAN_ORIGIN_MM.y });
  return {
    walls: read.walls.map((w) => ({ start: p(w.start), end: p(w.end), thicknessMm: w.thicknessMm })),
    doors: read.doors.map((d) => ({ ...d, hinge: p(d.hinge), strike: p(d.strike), leafTip: p(d.leafTip) })),
  };
}

function expectPoint(actual: { x: number; y: number }, expected: readonly [number, number]) {
  expect(Math.abs(actual.x - expected[0])).toBeLessThanOrEqual(1);
  expect(Math.abs(actual.y - expected[1])).toBeLessThanOrEqual(1);
}

describe("reading walls and doors from a one-sheet vector PDF", () => {
  let sheet: { vectors: UnderlayVectorData; warnings: readonly string[] };
  beforeAll(async () => {
    sheet = await readFixtureSheet();
  }, 90_000);

  it("reads the sheet's linework and text through PDF.js", () => {
    expect(sheet.warnings).toEqual([]);
    expect(sheet.vectors.segments.length).toBeGreaterThanOrEqual(16 + 2 + 16);
    expect(sheet.vectors.texts?.map((t) => t.text)).toEqual(expect.arrayContaining(["OFFICE 101"]));
  });

  it("reads the room's four walls, joined at their corners, each 200 mm thick", () => {
    const read = readPlanFromVectors(sheet.vectors, { mmPerPoint: PLAN_MM_PER_POINT });
    const { walls } = local(read);
    expect(walls).toHaveLength(4);
    const expected: Array<readonly [readonly [number, number], readonly [number, number]]> = [
      [[0, 0], [0, 4000]],
      [[0, 0], [6000, 0]],
      [[0, 4000], [6000, 4000]],
      [[6000, 0], [6000, 4000]],
    ];
    expected.forEach(([s, e], i) => {
      expectPoint(walls[i]!.start, s);
      expectPoint(walls[i]!.end, e);
      expect(Math.abs(walls[i]!.thicknessMm - 200)).toBeLessThanOrEqual(1);
    });
    expect(read.notes).toEqual([]);
  });

  it("reads both doors with hinge, strike, leaf and the wall each opens in", () => {
    const read = readPlanFromVectors(sheet.vectors, { mmPerPoint: PLAN_MM_PER_POINT });
    const { walls, doors } = local(read);
    expect(doors).toHaveLength(2);
    const [d1, d2] = [...doors].sort((a, b) => a.hinge.x - b.hinge.x);

    // Door 1: bottom wall, fully open, opening x 1000 to 1900.
    expectPoint(d1!.hinge, [1000, 100]);
    expectPoint(d1!.strike, [1900, 100]);
    expectPoint(d1!.leafTip, [1000, 1000]);
    expect(Math.abs(d1!.widthMm - 900)).toBeLessThanOrEqual(1);
    expect(Math.abs(d1!.swingDeg - 90)).toBeLessThanOrEqual(0.5);
    expectPoint(walls[d1!.wallIndex!]!.end, [6000, 0]);
    expectPoint(walls[d1!.wallIndex!]!.start, [0, 0]);
    expect(Math.abs(d1!.centerAlongWallMm! - 1450)).toBeLessThanOrEqual(1);

    // Door 2: right wall, drawn 83.5 degrees open, leaf and swing in one path.
    expectPoint(d2!.hinge, DOOR2_HINGE);
    expectPoint(d2!.strike, DOOR2_STRIKE);
    expectPoint(d2!.leafTip, DOOR2_TIP);
    expect(Math.abs(d2!.widthMm - 900)).toBeLessThanOrEqual(1);
    expect(Math.abs(d2!.swingDeg - 83.5)).toBeLessThanOrEqual(0.5);
    expectPoint(walls[d2!.wallIndex!]!.start, [6000, 0]);
    expectPoint(walls[d2!.wallIndex!]!.end, [6000, 4000]);
    expect(Math.abs(d2!.centerAlongWallMm! - 1950)).toBeLessThanOrEqual(1);
  });

  it("says when a swing has no leaf instead of dropping it, and keeps the wall broken there", () => {
    // The same sheet without door 1's leaf line (hinge (1000,100) to (1000,1000), in sheet points).
    const k = PLAN_MM_PER_POINT;
    const hx = (PLAN_ORIGIN_MM.x + 1000) / k;
    const isLeaf = ([ax, ay, bx, by]: readonly number[]) =>
      Math.abs(ax! - hx) < 0.01 && Math.abs(bx! - hx) < 0.01 && Math.abs(Math.min(ay!, by!) - (PLAN_ORIGIN_MM.y + 100) / k) < 0.01 && Math.abs(Math.max(ay!, by!) - (PLAN_ORIGIN_MM.y + 1000) / k) < 0.01;
    const vectors = { ...sheet.vectors, segments: sheet.vectors.segments.filter((s) => !isLeaf(s)) };
    expect(vectors.segments.length).toBe(sheet.vectors.segments.length - 1);
    const read = readPlanFromVectors(vectors, { mmPerPoint: k, units: "metric" });
    expect(read.doors).toHaveLength(1);
    expect(read.notes).toHaveLength(1);
    expect(read.notes[0]).toMatch(/^A door swing centred at \([^()]+, [^()]+\) from the sheet origin has no leaf line from its centre to the end of the arc, so it was not read as a door\. Draw the leaf, or place this door by hand\.$/);
    // With no door to bridge it, the bottom wall reads as the two pieces either side of the opening.
    expect(local(read).walls).toHaveLength(5);
  });

  const controls = [
    { sheet: { x: 100, y: 100 }, modelMm: { x: 10, y: 20 } },
    { sheet: { x: 100 + 6000 / PLAN_MM_PER_POINT, y: 100 }, modelMm: { x: 10, y: 6020 } },
    { sheet: { x: 100, y: 100 + 4000 / PLAN_MM_PER_POINT }, modelMm: { x: -3990, y: 20 } },
  ];
  const frame = { controls, toleranceMm: 1, crop: { minX: 80, minY: 80, maxX: 498, maxY: 360 } };
  it("checks a rotated frame on the PDF, excludes an inset and maps both door ends", () => {
    const read = readRegisteredPlan({ ...sheet.vectors, segments: [...sheet.vectors.segments,
      [500, 300, 600, 300, 0], [500, 310, 600, 310, 0], [450, 310, 510, 310, 0]] }, frame);
    expect(read.excludedSegments).toBe(3);
    expect(read.mmPerPoint).toBeCloseTo(PLAN_MM_PER_POINT);
    expect(Math.max(...read.residualsMm)).toBeLessThan(1);
    expect(read.walls).toHaveLength(4);
    expect(read.doors).toHaveLength(2);
    const bottom = read.doors.find(d => d.hinge.y < 2000)!;
    expectPoint(bottom.hinge, [-90, 1020]);
    expectPoint(bottom.strike, [-90, 1920]);
    expectPoint(bottom.leafTip, [-990, 1020]);
    expect(read.labels.map(l => l.text)).toContain("OFFICE 101");
  });

  it("refuses a reflected, inconsistent or degenerate reference frame", () => {
    const check = (x: number) => readRegisteredPlan(sheet.vectors, { ...frame, controls: [
      controls[0]!, controls[1]!, { ...controls[2]!, modelMm: { x, y: 20 } },
    ] });
    expect(() => check(4010)).toThrow("Grid control 3");
    expect(() => check(-3988)).toThrow("Grid control 3");
    expect(() => readRegisteredPlan(sheet.vectors, { ...frame, controls: [controls[0]!, ...controls] })).toThrow("distinct");
    expect(() => readRegisteredPlan(sheet.vectors, { ...frame, controls: [controls[0]!, controls[1]!, controls[0]!] })).toThrow("off the baseline");
    expect(() => readRegisteredPlan(sheet.vectors, { ...frame, toleranceMm: NaN })).toThrow("tolerance");
    expect(() => readRegisteredPlan({ ...sheet.vectors, segments: [] }, frame)).toThrow("No complete");
  });

  it("asks for the scale rather than guessing it", () => {
    expect(() => readPlanFromVectors(sheet.vectors, { mmPerPoint: 0 })).toThrow("Give the sheet scale as model millimetres per sheet point (17.639 at 1:50).");
  });
});
