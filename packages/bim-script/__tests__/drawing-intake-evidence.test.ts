/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, documents, runScript, sliceModel, units, type DrawingIntakeEvidence, type DrawingIntakeSpec, type ScriptDefinition } from "../src";

const FEATURES = serverProtocol().features;
const READS: ScriptReads = { levels: true, kinds: ["drawing_underlay"] };
const SOURCE = { provider: "workspace", ref: "floor-plan", page: 2 } as const;
const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
const SPEC = {
  underlay: "a-101",
  expectedSource: SOURCE,
  controls: [{ atSource: { x: 30, y: 50, unit: "pdf_point" }, modelAt: point(397, 2396) }],
} as const;

function execute(model: ModelState, script: ScriptDefinition) {
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sample" });
}

async function fixture(): Promise<ModelState> {
  const base: ModelState = { modelId: "drawing-intake-sample", revision: 4 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      building.level(ctx, { id: "L1", name: "Ground", elevation: units.mm(0) });
      ctx.edit({ type: "place_underlay", underlayId: "a-101", levelId: "L1", source: { ...SOURCE, format: "pdf", name: "A-101.pdf" } });
      ctx.edit({ type: "calibrate_underlay", underlayId: "a-101", calibration: { method: "two_points", a: { x: 10, y: 20 }, b: { x: 110, y: 20 }, distanceMm: 2000 }, modelAt: { x: 1000, y: 2000 }, rotationDeg: 90 });
      ctx.edit({ type: "place_underlay", underlayId: "a-102", levelId: "L1", source: { ...SOURCE, page: 1, format: "pdf", name: "A-102.pdf" } });
      ctx.edit({ type: "place_underlay", underlayId: "scan", levelId: "L1", source: { provider: "workspace", ref: "scan-a", format: "image", name: "Scan.png" } });
      ctx.edit({ type: "calibrate_underlay", underlayId: "scan", calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 50, y: 0 }, distanceMm: 500 } });
      ctx.edit({ type: "edit_underlay", underlayId: "scan", locked: true, hidden: true });
      ctx.edit({ type: "place_underlay", underlayId: "cad", levelId: "L1", source: { provider: "workspace", ref: "cad-a", format: "dxf", name: "Background.dxf" } });
      ctx.edit({ type: "calibrate_underlay", underlayId: "cad", calibration: { method: "cad_units", unit: "mm" } });
    },
  });
  let model: ModelState | undefined;
  const check = checkScriptOutput(base, await execute(base, setup), { features: FEATURES, pictures: false, onAfterEdits(after) { model = after; } });
  if (!check.ok || !model) throw new Error("The underlay fixture didn't build.");
  return model;
}

async function receipt(model: ModelState, spec: DrawingIntakeSpec, reads = READS) {
  const script = defineScript({
    kind: "layout", reads, parameters: {},
    run(ctx) { ctx.report("reference", documents.drawingIntakeEvidence(ctx, spec)); },
  });
  const result = await execute(model, script);
  expect(result.kind).toBe("edits");
  if (result.kind === "edits") expect(result.batches).toEqual([]);
  expect(result.report?.[0]?.value).toBeDefined();
  return result.report?.[0]?.value as DrawingIntakeEvidence;
}

describe("stored drawing-intake evidence", () => {
  let model: ModelState;
  beforeAll(async () => { model = await fixture(); });

  it("reports the exact source pointer and nonzero model residual without staging anything", async () => {
    const before = JSON.stringify(model);
    const result = await receipt(model, SPEC);
    expect(result).toMatchObject({
      status: "recorded_reference", sourcePointerMatch: "matched", source: { ...SOURCE, name: "A-101.pdf", format: "pdf" },
      levelId: "L1", recordVersion: model.elements["a-101"]?.version, revision: model.revision,
      contentVersion: "not_pinned", hostFile: "not_checked", placement: "calibrated",
      nativeConversion: "not_available_from_underlay", nativeGeometryEdit: "not_available_from_underlay", originalSourceExport: "not_available_from_underlay",
      calibration: { method: "two_points", sourceOrigin: { x: 10, y: 20, unit: "pdf_point" }, modelOrigin: point(1000, 2000), lengthPerSourceUnit: units.mm(20) },
      alignment: { status: "compared", controls: [{ mapped: point(400, 2400), expected: point(397, 2396), offset: point(3, 4), distance: units.mm(5) }] },
    });
    expect(JSON.stringify(model)).toBe(before);
  });

  it("distinguishes a stored image's locked placement from a missing calibration", async () => {
    expect(await receipt(model, { underlay: "scan", controls: [{ atSource: { x: 5, y: 8, unit: "image_pixel" }, modelAt: point(50, 80) }] })).toMatchObject({
      status: "recorded_reference", sourcePointerMatch: "not_checked", locked: true, hidden: true, placement: "locked",
      alignment: { status: "compared", controls: [{ distance: units.mm(0) }] },
    });
    const waiting = await receipt(model, { underlay: "a-102" });
    expect(waiting).toMatchObject({ status: "recorded_reference", placement: "calibration_needed", alignment: { status: "not_checked" } });
    expect(waiting).not.toHaveProperty("calibration");
  });

  it("does not mistake a stored and calibrated DXF record for usable linked CAD", async () => {
    const result = await receipt(model, { underlay: "cad" });
    expect(result).toMatchObject({ status: "not_checked", source: { format: "dxf" }, contentVersion: "not_pinned", reason: expect.stringContaining("not proof of readable CAD") });
    expect(result).not.toHaveProperty("calibration");
  });

  it("refuses a stale file, provider or page pointer without claiming an alignment result", async () => {
    for (const expectedSource of [{ ...SOURCE, ref: "new" }, { ...SOURCE, provider: "other" }, { ...SOURCE, page: 1 }]) {
      const result = await receipt(model, { ...SPEC, expectedSource });
      expect(result).toMatchObject({ status: "not_checked", reason: expect.stringContaining("reviewed pointer") });
      expect(result).not.toHaveProperty("alignment");
    }
  });

  it("requires the actual level and record, not shapes inferred from an incomplete slice", async () => {
    expect(await receipt(model, SPEC, { ids: ["a-101", "L1"] })).toMatchObject({ status: "recorded_reference" });
    expect(await receipt(model, SPEC, { ids: ["a-101"] })).toMatchObject({ status: "not_checked", reason: expect.stringContaining("own level") });
    expect(await receipt(model, SPEC, { levels: true })).toMatchObject({ status: "not_checked", reason: expect.stringContaining("underlay record") });
  });

  it("reports no alignment when controls are absent, out of scope, or use the wrong source units", async () => {
    const unitMismatch = [{ ...SPEC.controls[0], atSource: { x: 30, y: 50, unit: "image_pixel" as const } }];
    for (const controls of [[], [...SPEC.controls, ...unitMismatch], Array.from({ length: 17 }, () => SPEC.controls[0])]) {
      const result = await receipt(model, { ...SPEC, controls });
      expect(result).toMatchObject({ status: "recorded_reference", alignment: { status: "not_checked" } });
      expect(result).not.toHaveProperty("alignment.controls");
    }
  });
});
