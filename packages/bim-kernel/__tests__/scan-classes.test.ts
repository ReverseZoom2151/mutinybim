/**
 * @jest-environment node
 *
 * #5279 slice 8: a LAS point's class code is read (low 5 bits for formats 0 to 5, the full byte for 6 to 10), kept
 * through the voxel sample and counted over the whole file. A filter that finds nothing says why.
 */
import {
  readScanCloud,
  scanClassesProblem,
  scanClassLabel,
  scanClassName,
  scanClassReason,
  scanCutWithClasses,
  scanPointsOfClasses,
  writeLas12,
  type ScanLink,
} from "../src";

const LINK: ScanLink = { id: "classes", label: "Classes", digest: `sha384:${"0".repeat(96)}`, format: "las", units: "m", basis: { kind: "file_origin" } };

/** A minimal uncompressed LAS 1.4 file, point format 6 (30-byte records, full classification byte at 16). */
function las14Format6(points: readonly (readonly [number, number, number])[], classes: readonly number[]): Uint8Array {
  const header = 375;
  const record = 30;
  const out = new Uint8Array(header + points.length * record);
  const v = new DataView(out.buffer);
  out.set([76, 65, 83, 70], 0);
  v.setUint16(6, 16, true); // WKT flag, required for formats 6 to 10
  v.setUint8(24, 1);
  v.setUint8(25, 4);
  v.setUint16(94, header, true);
  v.setUint32(96, header, true);
  v.setUint8(104, 6);
  v.setUint16(105, record, true);
  v.setUint32(107, 0, true);
  [131, 139, 147].forEach((at) => v.setFloat64(at, 0.001, true));
  v.setFloat64(179, 10, true); v.setFloat64(195, 10, true); v.setFloat64(211, 10, true);
  v.setBigUint64(247, BigInt(points.length), true);
  points.forEach((p, i) => {
    const at = header + i * record;
    v.setInt32(at, Math.round(p[0] * 1000), true);
    v.setInt32(at + 4, Math.round(p[1] * 1000), true);
    v.setInt32(at + 8, Math.round(p[2] * 1000), true);
    v.setUint8(at + 15, 0b1111); // classification flags: must not leak into the class
    v.setUint8(at + 16, classes[i] ?? 0);
  });
  return out;
}

it("reads each point's class from a LAS 1.2 file and counts the codes over the whole file", () => {
  const pts: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 1.2]];
  const cloud = readScanCloud(writeLas12(pts, { classification: [2, 2, 6, 31] }), LINK);
  expect(cloud.classes).toEqual([2, 2, 6, 31]);
  expect(cloud.classCounts).toEqual([{ code: 2, points: 2 }, { code: 6, points: 1 }, { code: 31, points: 1 }]);
  // Without classification every point is 0, never classified.
  const plain = readScanCloud(writeLas12(pts), LINK);
  expect(plain.classes).toEqual([0, 0, 0, 0]);
  expect(plain.classCounts).toEqual([{ code: 0, points: 4 }]);
});

it("keeps only the low 5 bits in formats 0 to 5: the synthetic, key-point and withheld flags are not the class", () => {
  const bytes = writeLas12([[0, 0, 0], [1, 1, 1]], { classification: [6, 2] });
  bytes[227 + 15] = 0b1110_0110; // withheld + key-point + synthetic flags over class 6
  expect(readScanCloud(bytes, LINK).classes).toEqual([6, 2]);
});

it("reads the full class byte in formats 6 to 10, user-defined codes included", () => {
  const cloud = readScanCloud(las14Format6([[0, 0, 0], [1, 0, 0], [2, 0, 0]], [6, 64, 200]), LINK);
  expect(cloud.pointFormat).toBe(6);
  expect(cloud.classes).toEqual([6, 64, 200]);
  expect(cloud.classCounts).toEqual([{ code: 6, points: 1 }, { code: 64, points: 1 }, { code: 200, points: 1 }]);
  expect(scanClassName(64)).toBe("user defined");
});

it("keeps each sample point's own class through the voxel sample, and counts dropped points in the file's counts", () => {
  // Two points in one 20 mm voxel: the first the file lists is kept, with its class.
  const cloud = readScanCloud(writeLas12([[0, 0, 0], [0.005, 0, 0], [1, 0, 0]], { classification: [6, 2, 5] }), LINK);
  expect(cloud.points.length / 3).toBe(2);
  expect(cloud.classes).toEqual([6, 5]);
  expect(cloud.classCounts).toEqual([{ code: 2, points: 1 }, { code: 5, points: 1 }, { code: 6, points: 1 }]);
  expect(scanClassReason(cloud, [2])).toMatch(/sample keeps no point of class 2 ground/);
});

it("keeps classes aligned when the voxel grows to fit the sample", () => {
  const pts: [number, number, number][] = [];
  const codes: number[] = [];
  for (let i = 0; i < 400; i++) { pts.push([i * 0.01, 0, 0]); codes.push(i % 2 ? 6 : 2); }
  const cloud = readScanCloud(writeLas12(pts, { classification: codes }), LINK, { samplePoints: 100 });
  expect(cloud.classes).toHaveLength(cloud.points.length / 3);
  // Every kept point's class is the one written for its x (x mm / 10 odd: building).
  cloud.classes!.forEach((c, i) => expect(c).toBe(Math.round((cloud.points[3 * i] ?? 0) / 10) % 2 ? 6 : 2));
});

it("filters the sample and a cut by class", () => {
  const cloud = readScanCloud(writeLas12([[0, 0, 1.2], [1, 0, 1.2], [2, 0, 0], [3, 0, 1.2]], { classification: [6, 4, 2, 6] }), LINK);
  expect(scanPointsOfClasses(cloud, [2])).toEqual([2000, 0, 0]);
  const cut = scanCutWithClasses(cloud, 1200, 100);
  expect(cut.xy).toEqual([0, 0, 1000, 0, 3000, 0]);
  expect(cut.classes).toEqual([6, 4, 6]);
  const building = scanCutWithClasses(cloud, 1200, 100, [6]);
  expect(building.xy).toEqual([0, 0, 3000, 0]);
  expect(building.classes).toEqual([6, 6]);
  expect(scanCutWithClasses(cloud, 1200, 100, [9]).xy).toEqual([]);
});

it("names why a filter finds nothing, and checks the filter", () => {
  const cloud = readScanCloud(writeLas12([[0, 0, 0], [1, 0, 0]], { classification: [2, 6] }), LINK);
  expect(scanClassReason(cloud, [6])).toBeNull();
  expect(scanClassReason(cloud, [9, 17])).toBe("Point cloud classes holds no point of class 9 water, 17 bridge deck. It holds 2 ground (1 points), 6 building (1 points).");
  const { classes: _c, classCounts: _n, ...unclassified } = cloud;
  expect(scanClassReason(unclassified, [6])).toBe("Point cloud classes carries no point classes, so no point is of class 6 building.");
  expect(scanPointsOfClasses(unclassified, [6])).toEqual([]);
  expect(scanClassLabel(40)).toBe("40 reserved");
  expect(scanClassesProblem([2, 6])).toBeNull();
  for (const bad of [[], [256], [-1], [1.5], ["6"], [6, 6], Array.from({ length: 33 }, (_, i) => i), "6"]) expect(scanClassesProblem(bad)).not.toBeNull();
});

it("writes class codes 0 to 31 only, one per point", () => {
  expect(() => writeLas12([[0, 0, 0]], { classification: [32] })).toThrow(RangeError);
  expect(() => writeLas12([[0, 0, 0]], { classification: [1, 2] })).toThrow(RangeError);
});
