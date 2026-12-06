/** @jest-environment node */
import { createHash } from "node:crypto";
import { ACadVersion, CadDocument, DwgWriter, Layer, Line, UnitsType, XYZ } from "@node-projects/acad-ts";
import { asElementId, asRevision, DEFAULT_SETTINGS, type BimElement, type Level, type ModelState, type MepSystem, type RunSegment } from "@permitzip/bim-kernel";
import { END_INVERT_KEY, OUTER_DIAMETER_KEY, START_INVERT_KEY } from "@permitzip/bim-pack/runtime";
import { CIVIL_STORM_SERVICE, gradingSurfaceRecord, UTILITY_SERVICE } from "@permitzip/bim-pack-civil";
import { qty } from "@permitzip/bim-units";
import { runMutiny, type MutinyIo } from "../src/cli";

// Full core preview/apply cases launch local script workers, including cold runs on shared CI agents.
jest.setTimeout(90_000);

const id = asElementId;
const level: Level = { kind: "level", id: id("site"), version: 1, authoredRev: {}, name: "Site", elevationMm: 0 };
const systems = [UTILITY_SERVICE.water, UTILITY_SERVICE.sanitary, CIVIL_STORM_SERVICE];
const layers = ["WATER", "SAN", "STORM"];
const pipes = layers.flatMap((layer, i): BimElement[] => {
  const system: MepSystem = { kind: "mep_system", id: id(layer + "-sys"), version: 1, authoredRev: {}, name: layer, systemKind: systems[i]!, domain: "pipe",
    ...(i > 0 ? { design: { pipe: { slopes: [{ maxNominalIn: 6, inPerFt: 0.125 }] } } } : {}) };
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
  const names = [...new Set([...layers, ...lines.map((line) => line[0])])];
  return ["0", "SECTION", "2", "HEADER", "9", "$ACADVER", "1", "AC1015", "9", "$INSUNITS", "70", unit, "0", "ENDSEC",
    "0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "LAYER", "70", names.length,
    ...names.flatMap((name) => ["0", "LAYER", "2", name, "70", 0, "62", 7, "6", "Continuous"]), "0", "ENDTAB", "0", "ENDSEC",
    "0", "SECTION", "2", "ENTITIES",
    ...lines.flatMap(([layer, x, y, z, ex, ey, ez]) => ["0", "LINE", "8", layer, "10", x, "20", y, "30", z, "11", ex, "21", ey, "31", ez]),
    "0", "ENDSEC", "0", "EOF", ""].join("\n");
}
const sha = (s: string | Uint8Array) => createHash("sha512").update(s).digest("hex");

function dwg(segments: readonly Segment[]): Uint8Array {
  const doc = new CadDocument(ACadVersion.AC1018);
  if (!doc.header) throw new Error("Missing synthetic DWG header.");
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

async function run(after: string | Uint8Array, change: Record<string, unknown> = {}, options: { mode?: string; args?: string[]; saved?: ModelState; destinationExists?: boolean } = {}) {
  const useDwg = typeof after !== "string";
  const before = useDwg ? dwg([water, san, storm]) : dxf([water, san, storm]);
  const suffix = useDwg ? ".dwg" : ".dxf";
  const saved = JSON.stringify(options.saved ?? model);
  const files: Record<string, string | Uint8Array> = { ["before" + suffix]: before, ["after" + suffix]: after, "native.json": saved, "basis.json": JSON.stringify({
    schema: "civil.cad-utility-revision-basis/v1", nativeSha512: sha(saved), baselineSha512: sha(before), revisedSha512: sha(after),
    datum: "SYNTHETIC LOCAL CONTROL", surfaceId: ground.id, unit: "m", offsetMm: [0, 0, 0],
    bindings: layers.map((layer, i) => ({ layer, segmentId: layer, zReference: ["centerline", "invert", "crown"][i] })), ...change,
  }) };
  let output = "";
  let error = "";
  const writeFile = jest.fn();
  const writeNewFile = jest.fn(async (_name: string, _bytes: Uint8Array) => !options.destinationExists);
  const io: MutinyIo = { repoRoot: process.cwd(), readFile: async (name) => typeof files[name] === "string" ? Buffer.from(files[name]) : files[name]!,
    readFileIfExists: async () => null, writeFile, writeNewFile, stdout: (s) => { output = s; }, stderr: (s) => { error = s; } };
  const code = await runMutiny(["utility", options.mode ?? "review-cad", "before" + suffix, "after" + suffix, "native.json", "basis.json", ...(options.args ?? [])], io);
  expect(writeFile).not.toHaveBeenCalled();
  return { code, error, report: output ? JSON.parse(output) : null, writes: writeNewFile.mock.calls };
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

test("previews the audited pitch through the native host and applies only with the exact approval to a new file", async () => {
  const cad = dxf([water, revisedSan, storm]);
  const preview = await run(cad, {}, { mode: "preview-cad", args: ["SAN"] });
  expect(preview).toMatchObject({ code: 0, error: "", writes: [], report: { status: "previewed", nothing_changed: true,
    changes: { creates: 0, edits: 1, deletes: 0 } } });
  const result = await run(cad, {}, { mode: "apply-cad", args: ["SAN", preview.report.planSha512, "new.model.json"] });
  expect(result).toMatchObject({ code: 0, error: "", report: { status: "saved_new_model", savedRevision: 5 } });
  expect(result.writes).toHaveLength(1);
  const reopened = JSON.parse(new TextDecoder().decode(result.writes[0]![1])) as ModelState;
  expect(reopened.elements.SAN).toMatchObject({ end: { x: 3000, y: 2000, z: 1000 }, values: { [START_INVERT_KEY]: 1000, [END_INVERT_KEY]: 900 } });
  expect(reopened.elements.WATER).toEqual(model.elements.WATER);
  expect(reopened.elements.STORM).toEqual(model.elements.STORM);
  expect(reopened.connections).toEqual(model.connections);
  expect(await run(cad, {}, { mode: "apply-cad", args: ["SAN", "0".repeat(128), "new.model.json"] })).toMatchObject({
    code: 1, writes: [], error: expect.stringContaining("approval") });
  expect(await run(cad, {}, { mode: "apply-cad", args: ["SAN", preview.report.planSha512, "native.json"], destinationExists: true })).toMatchObject({
    code: 1, error: expect.stringContaining("No file was replaced.") });
});

test("refuses a plan shift, split line, or connected native target before preview", async () => {
  const select = { mode: "preview-cad", args: ["SAN"] };
  expect(await run(dxf([water, ["SAN", 1, 2, 1, 3.025, 2, 0.9], storm]), {}, select)).toMatchObject({
    code: 1, writes: [], error: expect.stringContaining("plan position") });
  expect(await run(dxf([water, ["SAN", 1, 2, 1, 2, 2, 0.95], ["SAN", 2, 2, 0.95, 3, 2, 0.9], storm]), {}, select)).toMatchObject({
    code: 1, writes: [], error: expect.stringContaining("split") });
  const saved = { ...model, elements: { ...model.elements, SAN: { ...model.elements.SAN as RunSegment, links: { end: { elementId: id("STORM"), port: "start" } } } } };
  expect(await run(dxf([water, revisedSan, storm]), {}, { ...select, saved })).toMatchObject({ code: 1, writes: [], error: expect.stringContaining("two open ends") });
});

test.each([
  ["WATER", ["WATER", 1, 1, 1.1, 3, 1, 1.025] as Segment],
  ["STORM", ["STORM", 1, 3, 1.2, 3, 3, 1.125] as Segment],
])("uses the reviewed elevation role when previewing and saving %s", async (segment, replacement) => {
  const cad = dxf([water, san, storm].map((line) => line[0] === segment ? replacement : line));
  const preview = await run(cad, {}, { mode: "preview-cad", args: [segment] });
  expect(preview).toMatchObject({ code: 0, error: "", writes: [], report: { status: "previewed", scope: { targetInverts: [1000, 925] } } });
  const result = await run(cad, {}, { mode: "apply-cad", args: [segment, preview.report.planSha512, "new.model.json"] });
  expect(result).toMatchObject({ code: 0, error: "", report: { status: "saved_new_model" } });
  const saved = JSON.parse(new TextDecoder().decode(result.writes[0]![1])) as ModelState;
  expect(saved.elements[segment]).toMatchObject({ end: { z: 1025 }, values: { [END_INVERT_KEY]: 925 } });
});

test("rejects a stale approval even when all mutable input digests are re-pinned", async () => {
  const cad = dxf([water, revisedSan, storm]);
  const preview = await run(cad, {}, { mode: "preview-cad", args: ["SAN"] });
  expect(preview.code).toBe(0);
  const saved = { ...model, revision: asRevision(5) };
  expect(await run(cad, {}, { saved, mode: "apply-cad", args: ["SAN", preview.report.planSha512, "new.model.json"] })).toMatchObject({
    code: 1, writes: [], error: expect.stringContaining("approval") });
});

test("lets the recorded project gravity rule refuse an excessively flat sanitary revision", async () => {
  const cad = dxf([water, ["SAN", 1, 2, 1, 3, 2, 0.998], storm]);
  expect(await run(cad, {}, { mode: "preview-cad", args: ["SAN"] })).toMatchObject({
    code: 1, writes: [], error: expect.stringContaining("flatter") });
});

test("does not guess a minimum slope for a site drain with no recorded rules", async () => {
  const sanitary = model.elements["SAN-sys"] as MepSystem;
  const { design: _design, ...withoutDesign } = sanitary;
  const saved = { ...model, elements: { ...model.elements, "SAN-sys": withoutDesign } };
  expect(await run(dxf([water, revisedSan, storm]), {}, { saved, mode: "preview-cad", args: ["SAN"] })).toMatchObject({
    code: 1, writes: [], error: expect.stringContaining("minimum-slope table") });
});

test.each([
  ["WATER", "centerline", 1.1, 1.05, 1.5],
  ["SAN", "invert", 1, 0.95, 2.5],
  ["STORM", "crown", 1.2, 1.15, 3.5],
])("previews and explicitly creates a new native %s pipe without touching the model template or existing network", async (template, role, startZ, endZ, y) => {
  const revised = dxf([water, san, storm, ["NEW", 1, y, startZ, 3, y, endZ]]);
  const args = [template, "survey-added", "NEW", role];
  const preview = await run(revised, {}, { mode: "preview-new-cad", args });
  expect(preview).toMatchObject({ code: 0, error: "", writes: [], report: { status: "previewed", changes: { creates: 1, edits: 0, deletes: 0 } } });
  const result = await run(revised, {}, { mode: "apply-new-cad", args: [...args, preview.report.planSha512, "new.model.json"] });
  expect(result).toMatchObject({ code: 0, error: "", report: { status: "saved_new_model" } });
  const saved = JSON.parse(new TextDecoder().decode(result.writes[0]![1])) as ModelState;
  expect(saved.elements["survey-added-s1"]).toMatchObject({ systemId: template + "-sys", links: {}, branches: [],
    start: { x: 1000, y: y * 1000, z: 1100 }, end: { x: 3000, y: y * 1000, z: 1050 },
    values: { [START_INVERT_KEY]: 1000, [END_INVERT_KEY]: 950, [OUTER_DIAMETER_KEY]: 200 } });
  for (const [key, element] of Object.entries(model.elements)) expect(saved.elements[key]).toEqual(element);
  expect(saved.connections).toEqual(model.connections);
});

test("refuses duplicate geometry, duplicate native IDs and split new layer", async () => {
  const args = ["SAN", "survey-added", "NEW", "invert"];
  expect(await run(dxf([water, san, storm, ["NEW", 1, 2, 1, 3, 2, 0.95]]), {}, { mode: "preview-new-cad", args })).toMatchObject({
    code: 1, writes: [], error: expect.stringContaining("duplicates") });
  expect(await run(dxf([water, san, storm, ["NEW", 1, 2.5, 1, 2, 2.5, 0.95], ["NEW", 2, 2.5, 0.95, 3, 2.5, 0.9]]), {}, { mode: "preview-new-cad", args })).toMatchObject({
    code: 1, writes: [], error: expect.stringContaining("exactly one 3D vector") });
  const saved = { ...model, elements: { ...model.elements, "survey-added-s1": model.elements.SAN! } };
  expect(await run(dxf([water, san, storm, ["NEW", 1, 2.5, 1, 3, 2.5, 0.95]]), {}, { saved, mode: "preview-new-cad", args })).toMatchObject({
    code: 1, writes: [], error: expect.stringContaining("already in the model") });
});

test("rejects partial overlap but reports a coincident saved endpoint without creating a link", async () => {
  const args = ["SAN", "survey-added", "NEW", "invert"];
  const overlapping = dxf([water, san, storm, ["NEW", 2, 2, 0.975, 3.5, 2, 0.9375]]);
  expect(await run(overlapping, {}, { mode: "preview-new-cad", args })).toMatchObject({
    code: 1, writes: [], error: expect.stringContaining("overlaps") });
  const endsMeet = dxf([water, san, storm, ["NEW", 3, 2, 0.95, 4, 2, 0.925]]);
  const preview = await run(endsMeet, {}, { mode: "preview-new-cad", args });
  expect(preview).toMatchObject({ code: 0, report: { scope: { nearbySavedEndpointCount: 1,
    nearbySavedEndpoints: [{ selectedEnd: "start", elementId: "SAN", savedEnd: "end" }], sourceConnections: "not_established" } } });
  const result = await run(endsMeet, {}, { mode: "apply-new-cad", args: [...args, preview.report.planSha512, "new.model.json"] });
  expect(result).toMatchObject({ code: 0 });
  const saved = JSON.parse(new TextDecoder().decode(result.writes[0]![1])) as ModelState;
  expect(saved.elements["survey-added-s1"]).toMatchObject({ links: {}, branches: [] });
  expect(saved.elements.SAN).toEqual(model.elements.SAN);
});

test.each([
  ["WATER", "centerline", 1.05, 1.025, 1],
  ["SAN", "invert", 0.95, 0.925, 2],
  ["STORM", "crown", 1.15, 1.125, 3],
])("creates and joins one %s relationship only after explicit endpoint selection and approval", async (template, role, startZ, endZ, y) => {
  const revised = dxf([water, san, storm, ["NEW", 3, y, startZ, 4, y, endZ]]);
  const args = [template, "survey-connected", "NEW", role, "start", template, "end"];
  const preview = await run(revised, {}, { mode: "preview-join-cad", args });
  expect(preview).toMatchObject({ code: 0, error: "", writes: [], report: { status: "previewed", changes: { creates: 1, edits: 1, deletes: 0 },
    scope: { junction: { newEnd: "start", existingId: template, existingEnd: "end", gapMm: 0 } } } });
  const result = await run(revised, {}, { mode: "apply-join-cad", args: [...args, preview.report.planSha512, "joined.model.json"] });
  expect(result).toMatchObject({ code: 0, error: "", report: { status: "saved_new_model" } });
  const saved = JSON.parse(new TextDecoder().decode(result.writes[0]![1])) as ModelState;
  expect(saved.elements["survey-connected-s1"]).toMatchObject({ links: { start: { elementId: template, port: "end" } }, branches: [],
    start: { x: 3000, y: y * 1000, z: 1050 }, end: { x: 4000, y: y * 1000, z: 1025 } });
  expect(saved.elements[template]).toMatchObject({ links: { end: { elementId: "survey-connected-s1", port: "start" } },
    start: { x: 1000, y: y * 1000, z: 1100 }, end: { x: 3000, y: y * 1000, z: 1050 } });
  for (const [key, element] of Object.entries(model.elements)) if (key !== template) expect(saved.elements[key]).toEqual(element);
});

test("rejects a gap, unrelated system, opposing gravity and endpoints that do not face", async () => {
  const args = ["SAN", "survey-connected", "NEW", "invert", "start", "SAN", "end"];
  const good = dxf([water, san, storm, ["NEW", 3, 2, 0.95, 4, 2, 0.925]]);
  const check = (cad: string, expected: string, selection = args) =>
    expect(run(cad, {}, { mode: "preview-join-cad", args: selection })).resolves.toMatchObject({ code: 1, writes: [], error: expect.stringContaining(expected) });
  await check(dxf([water, san, storm, ["NEW", 3.01, 2, 0.95, 4, 2, 0.925]]), "will not snap");
  await check(good, "same saved system", [...args.slice(0, 5), "STORM", "end"]);
  await check(dxf([water, san, storm, ["NEW", 3, 2, 0.95, 4, 2, 0.975]]), "continuous fall");
  await check(dxf([water, san, storm, ["NEW", 3, 2, 0.95, 3, 3, 0.925]]), "don't face");
});

test("an open-run approval is insufficient to make a connection", async () => {
  const revised = dxf([water, san, storm, ["NEW", 3, 2, 0.95, 4, 2, 0.925]]);
  const args = ["SAN", "survey-connected", "NEW", "invert"];
  const open = await run(revised, {}, { mode: "preview-new-cad", args });
  expect(open.code).toBe(0);
  expect(await run(revised, {}, { mode: "apply-join-cad", args: [...args, "start", "SAN", "end", open.report.planSha512, "new.model.json"] }))
    .toMatchObject({ code: 1, writes: [], error: expect.stringContaining("approval") });
});
