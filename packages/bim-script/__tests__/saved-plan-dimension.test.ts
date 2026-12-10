/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, asElementId, asRevision, reopenPlanDimension, savePlanDimension,
  type DrawingItem, type ModelState, type RunSegment, type GridLine } from "@permitzip/bim-kernel";
import { defineScript, drafting, runScript, sliceModel } from "../src";

const levelId = asElementId("L1"), viewId = asElementId("floor-plan"), itemId = asElementId("plan-dimension");
const meta = { version: 0, authoredRev: {} };
const duct = (id: string, x: number, z: number): RunSegment => ({ ...meta, kind: "run_segment", id: asElementId(id), domain: "duct",
  systemId: asElementId("SA"), levelId, start: { x, y: 0, z }, end: { x, y: 1000, z },
  size: { shape: "round", diameter: 200 }, links: {}, branches: [], flow: 0 });
const grid = (id: string, x: number, y: number): GridLine => ({ ...meta, kind: "grid", id: asElementId(id), label: id, partition: { level: "Level 1", zone: "main", discipline: "architecture" },
  start: { x, y }, end: { x, y: y + 1000 } });
const dimension: DrawingItem = { kind: "drawing_item", ...meta, id: itemId, ownerId: viewId, shape: "dimension",
  points: [{ x: 900, y: 900 }, { x: 9999, y: 900 }], dim: { kind: "aligned", offsetMm: 8, style: { units: "mm" },
    refs: [{ elementId: "duct-a", anchor: "start" }, { elementId: "duct-b", anchor: "start" }] } };
const model: ModelState = { modelId: "plan-evidence", revision: asRevision(12), settings: DEFAULT_SETTINGS, connections: [],
  elements: { "duct-a": duct("duct-a", 0, 0), "duct-b": duct("duct-b", 300, 400),
    "grid-0": grid("grid-0", 0, 0), "grid-1": grid("grid-1", 1400, 0), "grid-2": grid("grid-2", 0, 1700),
    [itemId]: dimension, [viewId]: { kind: "view", id: viewId, ...meta, name: "Floor plan", viewType: "floor_plan",
      cropMin: { x: -1000, y: -1000 }, cropMax: { x: 2000, y: 2000 }, props: { level: "Level 1", scale: 50 } },
    [levelId]: { ...meta, kind: "level", id: levelId, name: "Level 1", elevationMm: 0 } } };
const save = (m: ModelState) => {
  const saved = savePlanDimension(m, itemId);
  if (saved.kind !== "saved") throw new Error(JSON.stringify(saved));
  return saved.receipt;
};
const replace = (m: ModelState, item: DrawingItem): ModelState => ({ ...m, elements: { ...m.elements, [itemId]: item } });

it("reopens exact native endpoints after serialization, distinguishing plan length, 3D length, angle and displayed units", () => {
  const evidence = save(model);
  expect(reopenPlanDimension(JSON.parse(JSON.stringify(model)) as ModelState, evidence)).toMatchObject({ kind: "measured", viewId,
    dimensionLabel: "300", labelKind: "formatted_measure", projected: { kind: "length", value: 0.3 },
    runMeasurement: { distance: 0.5, inPlan: 0.3, angleIntoRuns: 0 } });
  const imperial = replace(model, { ...dimension, dim: { ...dimension.dim!, style: { units: "in" } } });
  expect(reopenPlanDimension(imperial, evidence)).toEqual({ kind: "unavailable", reason: "drawing_changed" });
  expect(reopenPlanDimension(imperial, save(imperial))).toMatchObject({ projected: { kind: "length", value: 0.3 }, dimensionLabel: '11 3/4"', labelKind: "formatted_measure" });
  const override = replace(imperial, { ...dimension, dim: { ...dimension.dim!, textOverride: "CHECK" } });
  expect(reopenPlanDimension(override, save(override))).toMatchObject({ projected: { kind: "length", value: 0.3 }, dimensionLabel: "CHECK", labelKind: "authored_override" });
});

it("reads the drawn angle from three saved native grid anchors rather than paper points", () => {
  const angular = replace(model, { ...dimension, points: [...dimension.points, { x: 900, y: 901 }],
    dim: { kind: "angular", offsetMm: 8, refs: ["grid-0", "grid-1", "grid-2"].map((elementId) => ({ elementId, anchor: "start" })) } });
  expect(reopenPlanDimension(angular, save(angular))).toMatchObject({ dimensionLabel: "90\u00b0", projected: { kind: "angle", value: Math.PI / 2 }, runMeasurement: null });
});

it("withholds changed, missing and stale anchors, a different model and tampered bytes", () => {
  const evidence = save(model);
  const { ["duct-b"]: removed, ...visible } = model.elements;
  expect(removed?.kind).toBe("run_segment");
  expect(reopenPlanDimension({ ...model, elements: visible }, evidence)).toEqual({ kind: "unavailable", reason: "anchor_unavailable" });
  const moved = { ...model, revision: asRevision(13), elements: { ...model.elements, "duct-b": duct("duct-b", 500, 400) } };
  expect(reopenPlanDimension(moved, evidence)).toEqual({ kind: "unavailable", reason: "anchor_changed" });
  expect(reopenPlanDimension({ ...model, revision: asRevision(13) }, evidence)).toEqual({ kind: "unavailable", reason: "stale_revision" });
  expect(reopenPlanDimension({ ...model, modelId: "unrelated" }, evidence)).toEqual({ kind: "unavailable", reason: "wrong_model" });
  expect(reopenPlanDimension(model, evidence.replace("plan-evidence", "other-model"))).toEqual({ kind: "unavailable", reason: "invalid_receipt" });
  expect(savePlanDimension(replace(model, { ...dimension, dim: { ...dimension.dim!, refs: [null, null] } }), itemId))
    .toEqual({ kind: "unavailable", reason: "unsupported_dimension" });
});

it.each([false, true])("the script cannot open a saved proof from omitted or staged records (staged: %s)", async (staged) => {
  const script = defineScript({ kind: "layout", reads: { levels: true, ids: [itemId, viewId, "duct-a", ...(staged ? ["duct-b"] : [])] }, parameters: {},
    run(ctx) {
      if (staged) ctx.edit({ type: "create_level", levelId: "preview", name: "Preview-only level", elevationMm: 9000 });
      ctx.report("review", drafting.reopenPlanDimension(ctx, save(model)));
    } });
  const run = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:o35-plan" });
  if (run.kind !== "edits") throw new Error("Expected layout output");
  expect(run.report?.[0]?.value).toEqual({ kind: "unavailable", reason: staged ? "script_has_edits" : "anchor_unavailable" });
});
