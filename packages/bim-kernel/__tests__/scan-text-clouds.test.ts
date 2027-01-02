/**
 * @jest-environment node
 *
 * Text point clouds (#5279, slice 1): XYZ, PTS and CSV files linked with a stated unit, read into the same bounded
 * voxel sample as LAS, and refused whole when a row isn't a point or the file is over the limits. Synthetic only.
 */
import { readScanCloud, scanCut, fitWallCandidates, scanLinkProblem, ScanReadError, SCAN_LIMITS, writeLas12, writeXyzText, type ScanLink } from "../src";

const LINK: ScanLink = { id: "scan", label: "Text scan", digest: `sha384:${"0".repeat(96)}`, format: "xyz", units: "m", basis: { kind: "file_origin" } };
const text = (s: string) => new TextEncoder().encode(s);
const read = (s: string | Uint8Array, link: Partial<ScanLink> = {}) => readScanCloud(typeof s === "string" ? text(s) : s, { ...LINK, ...link });
const refusal = (s: string | Uint8Array, link: Partial<ScanLink> = {}) => {
  try {
    read(s, link);
  } catch (err) {
    expect(err).toBeInstanceOf(ScanReadError);
    return (err as Error).message;
  }
  throw new Error("expected the file to be refused");
};

/** Two parallel faces of a 200 mm wall along x, 4 m long, every 50 mm and every 150 mm up to 2.55 m. */
function wallPoints(): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const y of [-0.1, 0.1]) for (let z = 0.15; z < 2.6; z += 0.15) for (let x = 0; x <= 4 + 1e-9; x += 0.05) out.push([Math.round(x * 1000) / 1000, y, Math.round(z * 1000) / 1000]);
  return out;
}

describe("reading a linked text point cloud", () => {
  it("reads XYZ rows under the stated unit and placement, as a text file with no coordinate system", () => {
    const cloud = read("1 2 3\n1.5 2 3\n4 5 0.25\n", { basis: { kind: "stated", translationMm: { x: 1000, y: -500, z: 100 }, rotationDeg: 90 } });
    expect(cloud).toMatchObject({ format: "xyz", version: "text", pointFormat: null, pointCount: 3, units: "m", crs: { records: [], wkt: null, interpreted: false } });
    expect(cloud.points.slice(0, 3)).toEqual([-1000, 500, 3100]);
    expect(cloud.headerBounds).toEqual({ min: [1, 2, 0.25], max: [4, 5, 3] });
    expect(cloud.colorsRgb).toBeUndefined();
  });

  it("takes the unit the person states: the same rows in feet and millimetres", () => {
    expect(read("10 0 0\n", { units: "ft" }).points[0]).toBeCloseTo(3048, 1);
    expect(read("10 0 0\n", { units: "mm" }).points[0]).toBe(10);
  });

  it("gives the same sample and the same walls as the LAS file of the same points", () => {
    const points = wallPoints();
    const las = readScanCloud(writeLas12(points), { ...LINK, format: "las" });
    const xyz = read(writeXyzText(points, { decimals: 0, scale: 1000 }), { units: "mm" });
    expect(xyz.pointCount).toBe(las.pointCount);
    expect(xyz.voxelMm).toBe(las.voxelMm);
    expect(xyz.points.length).toBe(las.points.length);
    const fit = (c: typeof las) => fitWallCandidates(scanCut(c.points, 1200, 100)).map((w) => [w.faces, w.thicknessMm, Math.round(w.lengthMm / 10)]);
    expect(fit(xyz)).toEqual(fit(las));
    expect(fit(xyz)).toEqual([[2, 200, 400]]);
  });

  it("thins a big file to the same bounded sample size as LAS", () => {
    const points: [number, number, number][] = [];
    for (let i = 0; i < 300; i++) for (let j = 0; j < 300; j++) points.push([i * 0.01, j * 0.01, 0]);
    const xyz = read(writeXyzText(points));
    const las = readScanCloud(writeLas12(points), { ...LINK, format: "las" });
    expect(xyz.points.length / 3).toBeLessThanOrEqual(SCAN_LIMITS.samplePoints);
    expect(xyz.voxelMm).toBe(las.voxelMm);
    expect(xyz.points.length).toBe(las.points.length);
    expect(readScanCloud(writeXyzText(points), { ...LINK }, { samplePoints: 500 }).points.length / 3).toBeLessThanOrEqual(500);
  });

  it("skips blank lines, comments and one heading row, and keeps colours only from stated columns", () => {
    const cloud = read("# made up\n\nX Y Z R G B\r\n0,0,0,255,0,10\r\n// next\n1\t0\t0\t0\t128\t255\r\n", { columns: { xyz: [0, 1, 2], rgb: [3, 4, 5] } });
    expect(cloud.pointCount).toBe(2);
    expect(cloud.points).toEqual([0, 0, 0, 1000, 0, 0]);
    expect(cloud.colorsRgb).toEqual([255, 0, 10, 0, 128, 255]);
    // Without stated columns an XYZ file's extra columns are left unread, not taken as colour.
    expect(read("0 0 0 255 0 10\n").colorsRgb).toBeUndefined();
  });

  it("reads the columns the person states, in any order", () => {
    const cloud = read("id,z,y,x\n7,3,2,1\n", { format: "csv", columns: { xyz: [3, 2, 1] } });
    expect(cloud.points).toEqual([1000, 2000, 3000]);
  });

  it("reads a CSV file on the delimiter its first row uses", () => {
    expect(read("x;y;z\n1.5;2;3\n", { format: "csv" }).points).toEqual([1500, 2000, 3000]);
    expect(read("1.5\t2\t3\n", { format: "csv" }).points).toEqual([1500, 2000, 3000]);
  });

  it("reads a PTS file's counts, its intensity column left alone and its colour from the seven-column layout", () => {
    const cloud = read("2\n0 0 0 -120 10 20 30\n1 0 0 -80 40 50 60\n1\n2 0 0 0 70 80 90\n", { format: "pts" });
    expect(cloud.pointCount).toBe(3);
    expect(cloud.colorsRgb).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90]);
    expect(read("1\n0 0 0 5\n", { format: "pts" }).colorsRgb).toBeUndefined();
  });
});

describe("refusing a text file that doesn't read as points", () => {
  it("refuses a row that isn't numbers, with its line number, rather than skipping it", () => {
    expect(refusal("0 0 0\n1 0 0\n1 zero 0\n")).toMatch(/line 3: "zero" is not a number/);
    expect(refusal("0 0 0\n0 0\n")).toMatch(/line 2 has 2 values; each row needs at least 3/);
    expect(refusal("x;y;z\n1,5;2;3\n", { format: "csv" })).toMatch(/line 2: "1,5" is not a number\. Use a decimal point/);
    expect(refusal("0 0 NaN\n")).toMatch(/"NaN" is not a number/);
    expect(refusal("0 0 1e999\n")).toMatch(/more than 100 km/);
  });

  it("keeps comma fields in place and never skips a damaged first point as a heading", () => {
    expect(refusal("NaN 2 3\n1 2 3\n")).toMatch(/line 1: "NaN" is not a number/);
    expect(refusal(",2,3\n4,5,6\n", { format: "csv" })).toMatch(/line 1: "" is not a number/);
    expect(refusal("missing 2 3\n4 5 6\n")).toMatch(/line 1: "missing" is not a number/);
    expect(refusal("5, ,7,9\n")).toMatch(/line 1: "" is not a number/);
    expect(refusal("1\n5,,7,9\n", { format: "pts" })).toMatch(/line 2: "" is not a number/);
    expect(read("easting,northing,elevation\n1,2,3\n", { format: "csv" }).points).toEqual([1000, 2000, 3000]);
    expect(read("1.5, 2,  3\n").points).toEqual([1500, 2000, 3000]);
  });

  it("preserves empty CSV cells and refuses decimal commas in whitespace-separated points", () => {
    const columns = { xyz: [1, 2, 3] } as const;
    expect(read("\t1\t2\t3\t99\n", { format: "csv", columns }).points).toEqual([1000, 2000, 3000]);
    expect(refusal("\t1\t2\t3\t99\n", { format: "csv" })).toMatch(/line 1: "" is not a number/);
    expect(refusal("1,5 2,5 3,5\n")).toMatch(/line 1: "5 2" is not a number/);
    expect(refusal("1\n1,5 2,5 3,5\n", { format: "pts" })).toMatch(/line 2: "5 2" is not a number/);
  });

  it("checks each PTS scan's point count before reading the next count", () => {
    expect(refusal("2\n1 2 3\n1\n3 4 5\n2 4 6\n", { format: "pts" })).toMatch(/line 3: the preceding PTS scan/);
    expect(read("1\n0 0 0 -120 301 400 500 600\n", { format: "pts" }).colorsRgb).toBeUndefined();
  });

  it("allows one heading row, never two", () => {
    expect(refusal("x y z\nx y z\n0 0 0\n")).toMatch(/line 2: "x" is not a number/);
  });

  it("refuses colours that aren't whole numbers from 0 to 255", () => {
    const columns = { xyz: [0, 1, 2], rgb: [3, 4, 5] } as const;
    expect(refusal("0 0 0 256 0 0\n", { columns })).toMatch(/colour "256" is not a whole number from 0 to 255/);
    expect(refusal("0 0 0 0.5 0 0\n", { columns })).toMatch(/colour "0\.5"/);
  });

  it("refuses a PTS file whose count is missing or doesn't match its rows", () => {
    expect(refusal("0 0 0\n", { format: "pts" })).toMatch(/line 1: a PTS file starts with its point count/);
    expect(refusal("3\n0 0 0\n1 0 0\n", { format: "pts" })).toMatch(/point count says 3 and it has 2 rows/);
  });

  it("refuses an empty file, a binary file, a CSV without delimiters and an over-long row", () => {
    expect(refusal("# nothing\n\n")).toMatch(/no point rows/);
    expect(refusal(writeLas12([[0, 0, 0]]))).toMatch(/not a XYZ text file \(it holds a zero byte\)/);
    expect(refusal("1 2 3\n", { format: "csv" })).toMatch(/line 1 has no comma, semicolon or tab/);
    expect(refusal(`0 0 0${" ".repeat(1100)}1\n`)).toMatch(/line 1 is longer than 1024 characters/);
  });

  it("refuses a file over the point limit, and over the byte limit before reading it", () => {
    expect(refusal(`${SCAN_LIMITS.points + 1}\n0 0 0\n`, { format: "pts" })).toMatch(/1 to 10,000,000 points/);
    const big = new Uint8Array(SCAN_LIMITS.bytes + 1);
    expect(refusal(big)).toMatch(/over 250 MB/);
  });

  it("refuses badly stated columns and columns on a LAS link", () => {
    expect(scanLinkProblem({ ...LINK, columns: null as never })).toMatch(/three different column numbers/);
    expect(scanLinkProblem({ ...LINK, columns: { xyz: [0, 1, 2], rgb: null as never } })).toMatch(/three different column numbers/);
    expect(scanLinkProblem({ ...LINK, columns: { xyz: [0, 0, 1] } })).toMatch(/three different column numbers/);
    expect(scanLinkProblem({ ...LINK, columns: { xyz: [0, 1, 2], rgb: [2, 3, 4] } })).toMatch(/three different column numbers/);
    expect(scanLinkProblem({ ...LINK, columns: { xyz: [0, 1, -1] } as never })).toMatch(/counted from 0/);
    expect(scanLinkProblem({ ...LINK, format: "las", columns: { xyz: [0, 1, 2] } })).toMatch(/columns are stated for a text file only/);
    expect(scanLinkProblem({ ...LINK, format: "ply" as never })).toMatch(/only uncompressed LAS and XYZ, PTS or CSV text are read/);
    expect(scanLinkProblem({ ...LINK, format: "csv" })).toBeNull();
  });
});
