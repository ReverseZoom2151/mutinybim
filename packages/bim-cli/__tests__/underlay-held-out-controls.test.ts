/** @jest-environment node */
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ACadVersion, CadDocument, DxfWriter, Line, UnitsType, XYZ } from "@node-projects/acad-ts";
import { parseCadFile } from "@permitzip/bim-cad";
import { asRevision, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { runScriptThroughCoreTools } from "@permitzip/bim-mcp/examples";
import { modelFileText, parseModelFile } from "../src/model-file";

const repoRoot = path.resolve(__dirname, "../../..");
const empty: ModelState = { modelId: "fixture-separated-drawing-controls", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const datum = { crsCode: "LOCAL:1", horizontalDatum: "Synthetic yard grid", verticalDatum: "Synthetic site level" };
const reads = { levels: true, kinds: ["site", "drawing_underlay"] };

type Point = readonly [number, number, number];
const architecture: readonly Point[] = [[0, 0, 0], [1000, 0, 0], [0, 500, 40], [1500, 500, 100]];
const structure: readonly Point[] = [[0, 0, 0], [0, -100, 0], [50, 0, 4], [50, -150, 10]];
const benchmarks = [
  { id: "A", name: "Setup A", eastingMm: 8000, northingMm: 21000, elevationMm: 3525 },
  { id: "B", name: "Setup B", eastingMm: 8000, northingMm: 22000, elevationMm: 3525 },
  { id: "C", name: "Check C", eastingMm: 7500, northingMm: 21000, elevationMm: 3565 },
  { id: "D", name: "Check D", eastingMm: 7500, northingMm: 22500, elevationMm: 3625 },
  { id: "D-xy", name: "Wrong horizontal", eastingMm: 7507, northingMm: 22500, elevationMm: 3625 },
  { id: "D-z", name: "Wrong elevation", eastingMm: 7500, northingMm: 22500, elevationMm: 3634 },
  { id: "A-label", name: "Alias of setup A", eastingMm: 8000, northingMm: 21000, elevationMm: 3525 },
];

function parsed(points: readonly Point[], unit: UnitsType) {
  const dxf = new CadDocument(ACadVersion.AC1018);
  dxf.header!.insUnits = unit;
  for (let i = 0; i < points.length; i += 2) {
    const line = new Line();
    line.startPoint = new XYZ(...points[i]!);
    line.endPoint = new XYZ(...points[i + 1]!);
    dxf.entities?.add(line);
  }
  const chunks: string[] = [];
  DxfWriter.writeToStream({ write: (chunk: string) => { chunks.push(chunk); } }, dxf, false);
  return parseCadFile(new TextEncoder().encode(chunks.join(""))).vectors;
}

function control(benchmarkId: string, [x, y, z]: Point) { return { benchmarkId, source: { x, y, z } }; }
type Control = ReturnType<typeof control>;
type Review = {
  basisDigest: string;
  status: string;
  sourceUnit: string;
  controls: { status: string; actualSharedMm?: Record<string, number>; horizontalResidualMm?: number; verticalResidualMm?: number }[];
  independentCheck?: { status: string; acceptedSetupDigest: string; currentSetupDigest: string };
};

function source(body: string) {
  return [
    'import { building, defineScript, documents, units } from "@permitzip/bim-script";',
    'export default defineScript({ kind: "layout", reads: ' + JSON.stringify(reads) + ', parameters: {}, run(ctx) {',
    body,
    '} });',
  ].join("\n");
}

async function setup() {
  const ad = parsed(architecture, UnitsType.Millimeters), sd = parsed(structure, UnitsType.Centimeters);
  expect(ad.cadUnit).toBe("mm");
  expect(sd.cadUnit).toBe("cm");
  expect(ad.segments3d).toHaveLength(1);
  expect(sd.segments3d).toHaveLength(1);
  const modelText = source([
    'ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 10000, northSouth: 20000, elevation: 3000 } });',
    'ctx.edit({ type: "set_true_north", angleDeg: 90 });',
    'ctx.edit({ type: "set_site_crs", ...' + JSON.stringify(datum) + ', linearUnit: "m", benchmarks: ' + JSON.stringify(benchmarks) + ' });',
    'const host = { kind: "level", level: building.level(ctx, { id: "L1", name: "Site platform", elevation: units.mm(400) }), elevationOffset: units.mm(125) } as const;',
    'const modelAt = { x: units.mm(1000), y: units.mm(2000) };',
    'documents.linkCad(ctx, { id: "architecture", name: "Architecture.dxf", format: "dxf", host, modelAt, locked: false, vectors: ' + JSON.stringify(ad) + ' });',
    'documents.linkCad(ctx, { id: "structure", name: "Structure.dxf", format: "dxf", host, modelAt, rotationDeg: 90, locked: false, vectors: ' + JSON.stringify(sd) + ' });',
  ].join("\n"));
  const run = await runScriptThroughCoreTools(empty, modelText, { apply: true, repoRoot });
  expect(run.ok ? "saved" : JSON.stringify({ checked: run.checked, preview: run.preview, applied: run.applied })).toBe("saved");
  return run.model;
}

interface CheckCase {
  readonly underlayId: string;
  readonly controls: readonly Control[];
  readonly independentCheck?: { readonly acceptedSetupDigest: string; readonly setupControls: readonly Control[] };
}

async function review(model: ModelState, checks: readonly CheckCase[]) {
  const src = source(checks.map((check, index) => 'ctx.report("Review ' + String(index) + '", documents.reviewUnderlayControls(ctx, { ...'
    + JSON.stringify({ ...datum, ...check }) + ', tolerance: units.mm(2) }));').join("\n"));
  const run = await runScriptThroughCoreTools(model, src, { apply: false, acceptReports: true, repoRoot });
  expect(run.ok ? run.preview?.status : JSON.stringify({ checked: run.checked, preview: run.preview })).toBe("reported");
  expect(run.applied).toBeNull();
  expect(modelFileText(run.model)).toBe(modelFileText(model));
  return (run.preview?.report as { label: string; value: Review }[]).map((row) => row.value);
}

it("preserves independently accepted horizontal and vertical controls through saved-model reopen", async () => {
  const approved = await setup();
  const fitA = [control("A", architecture[0]!), control("B", architecture[1]!)];
  const fitS = [control("A", structure[0]!), control("B", structure[1]!)];
  const [basisA, basisS] = await review(approved, [{ underlayId: "architecture", controls: fitA }, { underlayId: "structure", controls: fitS }]);
  expect(basisA?.status).toBe("aligned");
  expect(basisS?.status).toBe("aligned");
  expect(basisA?.basisDigest).not.toBe(basisS?.basisDigest);
  const saved = modelFileText(approved);
  const dir = mkdtempSync(path.join(tmpdir(), "mutiny-heldout-controls-"));
  const file = path.join(dir, "accepted.model.json");
  let reopened: ModelState;
  try {
    writeFileSync(file, saved, { flag: "wx" });
    reopened = parseModelFile(readFileSync(file, "utf8"), file);
  } finally {
    unlinkSync(file);
    rmdirSync(dir);
  }
  const checkA = { underlayId: "architecture", controls: [control("C", architecture[2]!), control("D", architecture[3]!)],
    independentCheck: { acceptedSetupDigest: basisA!.basisDigest, setupControls: fitA } };
  const checkS = { underlayId: "structure", controls: [control("C", structure[2]!), control("D", structure[3]!)],
    independentCheck: { acceptedSetupDigest: basisS!.basisDigest, setupControls: fitS } };
  const cases = [
    checkA, checkS,
    { ...checkA, controls: [checkA.controls[0]!, control("D-xy", architecture[3]!)] },
    { ...checkS, controls: [checkS.controls[0]!, control("D-z", structure[3]!)] },
    { ...checkA, controls: [control("A-label", architecture[0]!), checkA.controls[1]!] },
    { ...checkS, independentCheck: { acceptedSetupDigest: basisA!.basisDigest, setupControls: fitS } },
  ];
  const [a, s, badXY, badZ, overlap, stale] = await review(reopened, cases);
  for (const [result, unit, accepted] of [[a, "mm", basisA], [s, "cm", basisS]] as const) {
    expect(result).toMatchObject({ status: "aligned", sourceUnit: unit, independentCheck: {
      status: "accepted_setup", acceptedSetupDigest: accepted!.basisDigest, currentSetupDigest: accepted!.basisDigest,
    } });
    expect(result?.controls[0]?.actualSharedMm).toEqual({ eastWest: 7500, northSouth: 21000, elevation: 3565 });
    expect(result?.controls[1]?.actualSharedMm).toEqual({ eastWest: 7500, northSouth: 22500, elevation: 3625 });
  }
  expect(badXY).toMatchObject({ status: "mismatch", controls: [{ status: "within_tolerance" }, { horizontalResidualMm: 7, verticalResidualMm: 0 }] });
  expect(badZ).toMatchObject({ status: "mismatch", controls: [{ status: "within_tolerance" }, { horizontalResidualMm: 0, verticalResidualMm: -9 }] });
  expect(overlap).toMatchObject({ status: "insufficient_controls", independentCheck: { status: "overlapping_controls" } });
  expect(stale).toMatchObject({ status: "stale_basis", independentCheck: { status: "stale_setup" } });
  const shifted = await runScriptThroughCoreTools(reopened, source('documents.editUnderlay(ctx, "structure", { modelAt: { x: units.mm(1000), y: units.mm(2000) }, rotationDeg: 89 });'),
    { apply: true, repoRoot });
  expect(shifted.ok).toBe(true);
  const [stillA, changedS] = await review(shifted.model, [checkA, checkS]);
  expect(stillA?.basisDigest).toBe(a?.basisDigest);
  expect(changedS).toMatchObject({ status: "stale_basis", independentCheck: { status: "stale_setup" } });
  expect(modelFileText(reopened)).toBe(saved);
}, 45_000);
