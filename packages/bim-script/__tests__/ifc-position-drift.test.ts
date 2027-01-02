/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildSheetSceneFor, DEFAULT_SETTINGS, executeCommand, sheetProof, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { IFC_RECORD_EVIDENCE_SHOWCASE_SHEET, showcaseIfcRecordEvidenceSheet } from "../../bim-first-party/src/seed/showcase-ifc-record-evidence";
import example from "../examples/ifc-position-drift";
import { ifc, queryKitNamespace, runScript, sliceModel, type IfcPositionDriftOptions } from "../src";

installFirstPartyAddOns();
const empty = (): ModelState => ({ modelId: "drift", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const pair = (id: string, x: number, y: number, dz = 0) => ({
  id, original: { originMm: { x, y, z: 0 } },
  exported: { originMm: { x: 100 - y, y: 300 + x, z: 40 + dz } },
});
const anchors = [pair("A", 0, 0), pair("B", 6000, 0), pair("C", 0, 8000), pair("D", 6000, 8000)];

it("removes a whole-model turn and shift, compares the common basis and keeps unmeasurable rows", () => {
  const body = [{ x: 3000, y: 4000, z: 0 }, { x: 3200, y: 4200, z: 100 }];
  const moved = body.map(({ x, y, z }) => ({ x: 100 - y, y: 300 + x, z: z + 45 }));
  const pump = pair("Pump", 3000, 4000, 500);
  const pairs = [
    { ...anchors[0]!, original: { ...anchors[0]!.original, bodyPointsMm: body } },
    { id: "Unknown", original: {}, exported: {} },
    ...anchors.slice(1),
    { id: pump.id, original: { ...pump.original, bodyPointsMm: body }, exported: { ...pump.exported, bodyPointsMm: moved } },
  ];
  const read = ifc.positionDrift({ pairs });
  expect(read).toMatchObject({ wholeModel: { dxMm: 100, dyMm: 300, dzMm: 40, rotationDeg: 90 }, measured: 5, notMeasured: 1, over: 1, maxMm: 5, fittedTo: 4 });
  expect(read.objects[0]).toMatchObject({ basis: "placement", driftMm: 0 });
  expect(read.objects[1]).toMatchObject({ reason: "missing_pair", driftMm: null, over: null });
  expect(read.objects[5]).toMatchObject({ id: "Pump", basis: "body", driftMm: 5, over: true });
});

it("never treats an indeterminate fit as zero drift and rejects ambiguous or non-finite data", () => {
  expect(ifc.positionDrift({ pairs: anchors.slice(0, 2) })).toMatchObject({ wholeModel: null, maxMm: null, measured: 0, notMeasured: 2 });
  const bad = [{ pairs: [] }, { pairs: anchors, toleranceMm: -1 }, { pairs: [...anchors, pair(" A ", 0, 2)] }, { pairs: [pair("x", NaN, 0)] }, { pairs: anchors, file: "not-an-option" }];
  for (const value of bad) expect(() => ifc.positionDrift(value as IfcPositionDriftOptions)).toThrow(/ifc.positionDrift/);
});

it("finds and runs the read-only example and prints its result on G-930", async () => {
  expect(queryKitNamespace("ifc", "position drift")?.functions.map(e => e.name)).toContain("ifc.positionDrift");
  let model = empty();
  expect(example.manifest.reads).toEqual({});
  const output = await runScript(example, {
    slice: sliceModel(model, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:ifc-position-drift",
  });
  expect(output).toMatchObject({ batches: [], report: [{ value: { measured: 5, notMeasured: 0, over: 1, maxMm: 100, fittedTo: 4 } }] });
  for (const command of showcaseIfcRecordEvidenceSheet()) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const options = { projectName: "Showcase" };
  const sheet = IFC_RECORD_EVIDENCE_SHOWCASE_SHEET;
  const scene = buildSheetSceneFor(model, sheet, options);
  const text = (scene.textBlocks ?? []).flatMap(b => b.layout.lines.map(l => l.pieces.map(p => p.text).join(""))).join(" ");
  expect(text).toContain("ifc.positionDrift");
  expect(text).toMatch(/PUMP\s+100 mm/);
  expect(sheetProof(model, sheet, options).counts).toMatchObject({ collision: 0, note_overhang: 0, title_block_overflow: 0 });
});
