/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, asRevision, saveRunEndMeasurement, type ModelState, type RunSegment } from "@permitzip/bim-kernel";
import { defineScript, routes, runScript, sliceModel } from "../src";

const levelId = asElementId("L1");
const a = asElementId("duct-a");
const b = asElementId("duct-b");
const first = { elementId: a, end: "start" } as const;
const second = { elementId: b, end: "start" } as const;
const meta = { version: 0, authoredRev: {} };
const duct = (id: typeof a, x: number): RunSegment => ({ ...meta, kind: "run_segment", id, domain: "duct",
  systemId: asElementId("SA"), levelId, start: { x, y: 0, z: 0 }, end: { x, y: 1000, z: 0 },
  size: { shape: "round", diameter: 200 }, links: {}, branches: [], flow: 0 });
const model: ModelState = { modelId: "saved-duct-pair", revision: asRevision(12), settings: DEFAULT_SETTINGS, connections: [],
  elements: { [a]: duct(a, 0), [b]: duct(b, 500), [levelId]: { ...meta, kind: "level", id: levelId, name: "Level 1", elevationMm: 0 } } };

it.each([false, true])("only makes and reopens receipts from read saved anchors (preview staged: %s)", async (staged) => {
  const fullReceipt = saveRunEndMeasurement(model, first, second);
  if (!fullReceipt) throw new Error("Missing test witness");
  const script = defineScript({
    kind: "layout", reads: { levels: true, ids: staged ? [a, b] : [a] }, parameters: {},
    run(ctx) {
      if (staged) ctx.edit({ type: "create_level", levelId: "preview", name: "Only previewed", elevationMm: 3000 });
      ctx.report("new", routes.saveEndMeasurement(ctx, first, second));
      ctx.report("reopen", routes.reopenEndMeasurement(ctx, fullReceipt));
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:o35-test" });
  if (result.kind !== "edits") throw new Error("Expected a layout result");
  expect(result.steps).toBe(staged ? 1 : 0);
  expect(result.report).toEqual([
    { label: "new", value: null },
    { label: "reopen", value: { kind: "unavailable", reason: staged ? "script_has_edits" : "anchor_unavailable" } },
  ]);
});
