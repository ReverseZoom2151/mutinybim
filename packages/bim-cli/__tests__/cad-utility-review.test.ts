/** @jest-environment node */
import { createHash } from "node:crypto";
import { ACadVersion, CadDocument, DwgWriter, Layer, Line, UnitsType, XYZ } from "@node-projects/acad-ts";
import { asElementId, asRevision, DEFAULT_SETTINGS, type BimElement, type Level, type ModelState, type MepSystem, type RunSegment } from "@permitzip/bim-kernel";
import { END_INVERT_KEY, OUTER_DIAMETER_KEY, START_INVERT_KEY } from "@permitzip/bim-pack/runtime";
import { CIVIL_STORM_SERVICE, gradingSurfaceRecord, UTILITY_SERVICE } from "@permitzip/bim-pack-civil";
import { qty } from "@permitzip/bim-units";
import { runMutiny, type MutinyIo } from "../src/cli";

const id = asElementId;
const level: Level = { kind: "level", id: id("site"), version: 1, authoredRev: {}, name: "Site", elevationMm: 0 };
const systems = [UTILITY_SERVICE.water, UTILITY_SERVICE.sanitary, CIVIL_STORM_SERVICE];
const layers = ["WATER", "SAN", "STORM"];
const pipes = layers.flatMap((layer, i): BimElement[] => {
  const system: MepSystem = { kind: "mep_system", id: id(layer + "-sys"), version: 1, authoredRev: {}, name: layer, systemKind: systems[i]!, domain: "pipe" };
  const segment: RunSegment = { kind: "run_segment", id: id(layer), version: 1, authoredRev: {}, levelId: level.id, systemId: system.id,
    domain: "pipe", size: { shape: "pipe", nominalMm: 101.6, material: "pvc" },
    start: { x: 1000, y: (i + 1) * 1000, z: 1100 }, end: { x: 3000, y: (i + 1) * 1000, z: 1050 },
    links: {}, branches: [], flow: 0, values: { [START_INVERT_KEY]: 1000, [END_INVERT_KEY]: 950, [OUTER_DIAMETER_KEY]: 200 } };
  return [system, segment];
});
const ground = gradingSurfaceRecord(id("tin"), {
  id: "tin", name: "Synthetic TIN", role: "proposed", linearUnit: "mm", sourceLinearUnit: "millimeter",
  points: [[0, 0], [4000, 0], [4000, 4000], [0, 4000]].map(([x, y], i) => ({ id: "p" + i,
    easting: qty("length", x!, "mm"), northing: qty("length", y!, "mm"), elevation: qty("length", 2500, "mm") })),
  faces: [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }],
}, { levelId: level.id, levelName: level.name });
const model: ModelState = { modelId: "utility-cad-fixture", revision: asRevision(4), settings: DEFAULT_SETTINGS,
  elements: Object.fromEntries([level, ground, ...pipes].map((e) => [e.id, e])), connections: [] };

type Segment = readonly [string, number, number, number, number, number, number];
const water: Segment = ["WATER", 1, 1, 1.1, 3, 1, 1.05];
const san: Segment = ["SAN", 1, 2, 1, 3, 2, 0.95];
const storm: Segment = ["STORM", 1, 3, 1.2, 3, 3, 1.15];
const revisedSan: Segment = ["SAN", 3, 2, 0.9, 1, 2, 1];
function dxf(lines: readonly Segment[], unit = 6): string {
  return ["0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1015", "9", "$INSUNITS", "70", unit, "0", "ENDSEC",
    "0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "LAYER", "70", 3,
    ...layers.flatMap((name) => ["0", "LAYER", "2", name, "70", 0, "62", 7, "6", "Continuous"]), "0", "ENDTAB", "0", "ENDSEC",
    "0", "SECTION", "2", "ENTITIES",
    ...lines.flatMap(([layer, x, y, z, ex, ey, ez]) => ["0", "LINE", "8", layer, "10", x, "20", y, "30", z, "11", ex, "21", ey, "31", ez]),
    "0", "ENDSEC", "0", "EOF", ""].join("\n");
}
const sha = (s: string | Uint8Array) => createHash("sha512").update(s).digest("hex");

function dwg(segments: readonly Segment[]): Uint8Array {
  const doc = new CadDocument(ACadVersion.AC1018);
  doc.header.insUnits = UnitsType.Meters;
  const byName = new Map(layers.map((name) => [name, new Layer(name)]));
  for (const layer of byName.values()) doc.layers!.add(layer);
  for (const [layer, x, y, z, ex, ey, ez] of segments) {
    const line = new Line();
    line.layer = byName.get(layer)!;
    line.startPoint = new XYZ(x, y, z);
    line.endPoint = new XYZ(ex, ey, ez);
    doc.entities!.add(line);
  }
  return DwgWriter.writeToBuffer(doc);
}

async function run(after: string | Uint8Array, change: Record<string, unknown> = {}) {
  const useDwg = typeof after !== "string";
  const before = useDwg ? dwg([water, san, storm]) : dxf([water, san, storm]);
  const suffix = useDwg ? ".dwg" : ".dxf";
  const saved = JSON.stringify(model);
  const files: Record<string, string | Uint8Array> = { ["before" + suffix]: before, ["after" + suffix]: after, "native.json": saved, "basis.json": JSON.stringify({
    schema: "civil.cad-utility-revision-basis/v1", nativeSha512: sha(saved), baselineSha512: sha(before), revisedSha512: sha(after),
    datum: "SYNTHETIC LOCAL CONTROL", surfaceId: ground.id, unit: "m", offsetMm: [0, 0, 0],
    bindings: layers.map((layer, i) => ({ layer, segmentId: layer, zReference: ["centerline", "invert", "crown"][i] })), ...change,
  }) };
  let output = "";
  let error = "";
  const writeFile = jest.fn();
  const io: MutinyIo = { repoRoot: process.cwd(), readFile: async (name) => typeof files[name] === "string" ? Buffer.from(files[name]) : files[name]!,
    readFileIfExists: async () => null, writeFile, stdout: (s) => { output = s; }, stderr: (s) => { error = s; } };
  const code = await runMutiny(["utility", "review-cad", "before" + suffix, "after" + suffix, "native.json", "basis.json"], io);
  expect(writeFile).not.toHaveBeenCalled();
  return { code, error, report: output ? JSON.parse(output) : null };
}

test("pins the model and both actual DXFs and isolates a reversed sanitary invert revision", async () => {
  const result = await run(dxf([water, revisedSan, storm]));
  expect(result).toMatchObject({ code: 0, error: "", report: { modelRevision: 4, purpose: "review_only" } });
  const [w, s, t] = result.report.rows;
  expect(w.revised.endpointInvertDeltaMm).toEqual([0, 0]);
  expect(s.baseline.signedSlopePct).toBe(-2.5);
  expect(s.revised.signedSlopePct).toBe(-5);
  expect(s.revised.endpointCoverMm).toEqual([1300, 1400]);
  expect(s.revisionDelta).toEqual({ startInvertMm: 0, endInvertMm: -50 });
  expect(t.revised.endpointInvertDeltaMm).toEqual([0, 0]);
  expect(result.report.rows.map((r: { sourceConnections: string }) => r.sourceConnections)).toEqual(Array(3).fill("not_established"));
});

test("does not interpret split, missing, or flattened lines as connected native pipes", async () => {
  const result = await run(dxf([["WATER", 1, 1, 0, 3, 1, 0], ["STORM", 1, 3, 1.2, 2, 3, 1.175], ["STORM", 2, 3, 1.175, 3, 3, 1.15]]));
  expect(result.code).toBe(0);
  expect(result.report.rows.map((r: { revised: { state: string } }) => r.revised.state))
    .toEqual(["2d_or_mixed_source_review", "missing_line", "possible_split_or_multiple_lines"]);
  expect(result.report.rows.every((r: { revisionDelta: unknown }) => r.revisionDelta === null)).toBe(true);
});

test("rejects replaced bytes, wrong source unit and an unbound terrain surface", async () => {
  expect(await run(dxf([water]), { revisedSha512: "0".repeat(128) })).toMatchObject({ code: 1, error: expect.stringContaining("SHA-512") });
  expect(await run(dxf([water], 4))).toMatchObject({ code: 1, error: expect.stringContaining("metric unit") });
  expect(await run(dxf([water]), { surfaceId: "missing" })).toMatchObject({ code: 1, error: expect.stringContaining("grading surface") });
});

test("uses the same evidence path on actual binary DWGs", async () => {
  const result = await run(dwg([water, revisedSan, storm]));
  expect(result).toMatchObject({ code: 0, error: "" });
  expect(result.report.rows[1].revisionDelta).toEqual({ startInvertMm: 0, endInvertMm: -50 });
});
