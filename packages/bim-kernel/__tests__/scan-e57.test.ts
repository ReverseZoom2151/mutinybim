/**
 * E57 point clouds (#5279, slice 3): a native reader from the public file structure. Fixtures come from the test-only
 * writer in e57-fixtures.ts; none are downloaded.
 */
import { crc32c, E57_NOT_READ, readScanCloud, ScanReadError, scanLinkProblem, writeLas12, type ScanLink } from "../src";
import { writeE57 } from "./e57-fixtures";

const LINK: ScanLink = { id: "site", label: "Site scan", digest: `sha384:${"0".repeat(96)}`, format: "e57", units: "m", basis: { kind: "file_origin" } };
const room = (): [number, number, number][] => {
  const pts: [number, number, number][] = [];
  for (let i = 0; i < 40; i++) for (let k = 0; k < 10; k++) pts.push([i * 0.1, 0, k * 0.25], [i * 0.1, 3, k * 0.25], [-0.5, i * 0.075, k * 0.25]);
  return pts;
};
const triples = (flat: readonly number[]) => Array.from({ length: flat.length / 3 }, (_, i) => flat.slice(i * 3, i * 3 + 3));

describe("E57 point clouds", () => {
  it("checks pages with CRC-32C", () => {
    expect(crc32c(new TextEncoder().encode("123456789"))).toBe(0xe3069283);
  });

  it.each([54, 57, 63, 64])("restores small signed coordinates from %i-bit fields split over packets", (bits) => {
    const half = 1n << BigInt(bits - 1);
    const points = [[1.234, -0.567, 2.345], [0.001, 0.002, 0.003], [-3, 4, -5]] as const;
    const file = writeE57({ packetBytes: 37, scans: [{ points, coord: { kind: "scaled", scale: 0.001, min: -half, max: half - 1n } }] });
    expect(readScanCloud(file, LINK).points).toEqual([1234, -567, 2345, 1, 2, 3, -3000, 4000, -5000]);
  });

  it("reads float cartesian points into the same sample as the LAS copy of the same points", () => {
    const pts = room();
    const e57 = readScanCloud(writeE57({ scans: [{ name: "Room", points: pts }], coordinateMetadata: "LOCAL_CS[\"site\"]" }), LINK);
    const las = readScanCloud(writeLas12(pts), { ...LINK, format: "las" });
    expect(e57.format).toBe("e57");
    expect(e57.version).toBe("1.0");
    expect(e57.pointCount).toBe(pts.length);
    expect(e57.points).toEqual(las.points);
    expect(e57.voxelMm).toBe(las.voxelMm);
    expect(e57.boundsMm).toEqual(las.boundsMm);
    expect(e57.headerBounds).toEqual({ min: [0, 1, 2].map((a) => Math.min(...pts.map((p) => p[a] ?? 0))), max: [0, 1, 2].map((a) => Math.max(...pts.map((p) => p[a] ?? 0))) });
    expect(e57.crs).toEqual({ records: [], wkt: "LOCAL_CS[\"site\"]", interpreted: false });
    expect(e57.scans).toEqual([{ name: "Room", records: pts.length, points: pts.length, coordinates: "float", color: false, intensity: false, pose: null }]);
    expect(e57.colorsRgb).toBeUndefined();
  });

  it("applies each scan's pose, then the stated basis, across two scans with scaled-integer and single-float coordinates", () => {
    const a: [number, number, number][] = [[1, 0, 0], [2, 0, 0.5]];
    const b: [number, number, number][] = [[1, 0, 0], [0, 2, 1]];
    const s = Math.SQRT1_2;
    const file = writeE57({
      scans: [
        { name: "North", points: a, coord: { kind: "scaled", scale: 0.001 }, pose: { rotation: [1, 0, 0, 0], translation: [10, 0, 0] } },
        // A quarter turn about z: x goes to y.
        { name: "East", points: b, coord: { kind: "float", precision: "single" }, pose: { rotation: [s, 0, 0, s], translation: [0, 5, 0] } },
      ],
    });
    const cloud = readScanCloud(file, { ...LINK, basis: { kind: "stated", translationMm: { x: 100, y: 0, z: 0 }, rotationDeg: 0 } }, { voxelMm: 5 });
    expect(triples(cloud.points)).toEqual([[11100, 0, 0], [12100, 0, 500], [100, 6000, 0], [-1900, 5000, 1000]]);
    expect(cloud.scans?.map((x) => [x.name, x.coordinates, x.pose?.translationM])).toEqual([["North", "scaled_integer", [10, 0, 0]], ["East", "float", [0, 5, 0]]]);
  });

  it("decodes streams split over many packets and pages, skips invalid points and fields it doesn't keep, and keeps colour", () => {
    const pts = room();
    const colorsRgb = pts.flatMap((_, i) => [i % 256, (i * 7) % 256, 200]);
    const invalid = pts.map((_, i) => (i % 5 === 4 ? 2 : 0));
    const file = writeE57({ packetBytes: 96, scans: [{ points: pts, coord: { kind: "scaled", scale: 0.0005, min: -100_000, max: 100_000 }, colorsRgb, invalid, intensity: true }] });
    expect(file.length).toBeGreaterThan(20 * 1024);
    const cloud = readScanCloud(file, LINK, { voxelMm: 5 });
    const kept = pts.filter((_, i) => invalid[i] === 0);
    expect(cloud.pointCount).toBe(kept.length);
    expect(cloud.scans?.[0]).toMatchObject({ records: pts.length, points: kept.length, color: true, intensity: true, coordinates: "scaled_integer" });
    expect(triples(cloud.points)).toEqual(kept.map((p) => p.map((c) => Math.round(c * 10000) / 10)));
    const keptColors = colorsRgb.filter((_, j) => invalid[Math.floor(j / 3)] === 0);
    expect(cloud.colorsRgb).toEqual(keptColors);
  });

  it("thins a large E57 cloud to the sample limit on the same voxel grid as LAS", () => {
    const pts: [number, number, number][] = [];
    for (let i = 0; i < 200; i++) for (let k = 0; k < 20; k++) pts.push([i * 0.02, (i % 7) * 0.01, k * 0.05]);
    const e57 = readScanCloud(writeE57({ scans: [{ points: pts }] }), LINK, { samplePoints: 100 });
    const las = readScanCloud(writeLas12(pts), { ...LINK, format: "las" }, { samplePoints: 100 });
    expect(e57.points.length / 3).toBeLessThanOrEqual(100);
    expect(e57.voxelMm).toBe(las.voxelMm);
    expect(e57.points).toEqual(las.points);
  });

  it("refuses what it doesn't read, in words", () => {
    const pts = room().slice(0, 30);
    const refuse = (bytes: Uint8Array, link: ScanLink = LINK) => () => readScanCloud(bytes, link);
    expect(refuse(writeE57({ scans: [{ points: pts, sphericalOnly: true }] }))).toThrow(/spherical coordinates only/);
    expect(refuse(writeE57({ scans: [{ points: pts, codec: "zLibCodec" }] }))).toThrow(/zLibCodec codec; only bit packing/);
    expect(refuse(writeE57({ major: 2, scans: [{ points: pts }] }))).toThrow(/version 2\.0; only version 1\.x/);
    expect(refuse(writeLas12(pts))).toThrow(/is not an E57 file/);
    expect(refuse(writeE57({ scans: [{ points: pts, recordCount: 10_000_001 }] }))).toThrow(/at most 10,000,000/);
    expect(refuse(writeE57({ scans: [{ points: pts, recordCount: pts.length + 1 }] }))).toThrow(/ends before its last point/);
    expect(refuse(writeE57({ scans: [{ points: pts, invalid: pts.map(() => 1) }] }))).toThrow(/no valid cartesian points/);
    expect(refuse(writeE57({ scans: [{ points: pts, pose: { rotation: [2, 0, 0, 0], translation: [0, 0, 0] } }] }))).toThrow(/not a unit quaternion/);
    const damaged = writeE57({ scans: [{ points: pts }] });
    damaged[1500] = (damaged[1500] ?? 0) ^ 1;
    expect(refuse(damaged)).toThrow(/fails its checksum on page 2/);
    const whole = writeE57({ scans: [{ points: room() }] });
    expect(refuse(whole.subarray(0, whole.length - 1024))).toThrow(/length doesn't match/);
    expect(refuse(writeE57({ scans: [{ points: [[500_000, 0, 0]] }] }))).toThrow(/100 km/);
    expect(refuse(writeE57({ scans: [{ points: pts }] }))).not.toThrow();
    expect(() => readScanCloud(writeE57({ scans: [{ points: pts, sphericalOnly: true }] }), LINK)).toThrow(ScanReadError);
    expect(E57_NOT_READ.some((s) => s.includes("spherical"))).toBe(true);
  });

  it("asks an E57 link to state metres, and still refuses other formats", () => {
    expect(scanLinkProblem({ ...LINK, units: "mm" })).toMatch(/E57 coordinates are metres by the format/);
    expect(scanLinkProblem(LINK)).toBeNull();
    expect(scanLinkProblem({ ...LINK, format: "laz" as never })).toMatch(/only uncompressed LAS and E57/);
  });
});
