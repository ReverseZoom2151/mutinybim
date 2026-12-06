/** @jest-environment node */
import { resolve } from "node:path";
import { buildSheetSceneFor, dimensionLabels, dimensionPoints, dimensionValues, sceneToSvg, type ModelState } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { starterModel } from "../src/cli";
import { runScriptThroughCoreTools } from "../src/examples";

const ROOT = resolve(__dirname, "../../..");
const prefix = "str-bay-study";
const source = KIT_EXAMPLE_SOURCES["native-structural-bay-revision"] ?? "";
const key = (tail: string) => prefix + "-" + tail;
const svg = (model: ModelState) => sceneToSvg(buildSheetSceneFor(model, key("sheet"), { projectName: "Synthetic bays" }))
  .replace(/\u00a0/g, " ").replace(/&quot;/g, '"');
const dimension = (model: ModelState, bay: string) => {
  const view = model.elements[key("framing")];
  const item = model.elements[key(bay + "-span")];
  if (view?.kind !== "view" || item?.kind !== "drawing_item") throw new Error("Missing native dimension or framing view");
  return {
    item,
    values: dimensionValues(model, view, item),
    labels: dimensionLabels(model, view, item).map((text) => text.replace(/\u00a0/g, " ")),
    orphaned: dimensionPoints(model, view, item).orphaned,
  };
};
const row = (model: ModelState, id: string) => model.elements[key(id)];
const body = (result: Awaited<ReturnType<typeof runScriptThroughCoreTools>>) =>
  JSON.stringify({ stage: result.stage, checked: result.checked, preview: result.preview, applied: result.applied });

it("revises only the reviewed bay and updates live span dimensions on the same saved sheet", async () => {
  const run = (model: ModelState, apply: boolean, values?: { reviewedSpan: number; span: number }) =>
    runScriptThroughCoreTools(model, source, { repoRoot: ROOT, apply, ...(values ? { values } : {}) });
  const initial = starterModel("synthetic-structural-study");
  const seed = await run(initial, true);
  if (!seed.ok) throw new Error(body(seed));
  const before = seed.model;
  expect(before.revision).toBeGreaterThan(initial.revision);
  expect(svg(before)).toContain("SYNTHETIC STRUCTURAL BAY STUDY");
  expect(dimension(before, "a")).toMatchObject({ values: [6000], orphaned: [] });
  expect(dimension(before, "b")).toMatchObject({ values: [5200], orphaned: [] });
  expect(dimension(before, "a").labels.every((text) => svg(before).includes(text))).toBe(true);

  const values = { reviewedSpan: 6, span: 7.2 };
  const preview = await run(before, false, values);
  if (!preview.ok) throw new Error(body(preview));
  expect(preview.preview?.status).toBe("previewed");
  expect(preview.model).toEqual(before);
  expect(preview.model.revision).toBe(before.revision);
  expect(row(preview.model, "a-c2")).toMatchObject({ placement: { position: { x: 106_000, y: -30_000 } } });

  const landed = await run(before, true, values);
  if (!landed.ok) throw new Error(body(landed));
  const after = landed.model;
  expect(after.revision).toBeGreaterThan(before.revision);
  const keys = Object.keys(before.elements).sort();
  const changed = ["a-b1", "a-b2", "a-b3", "a-c2", "a-c3", "a-f2", "a-f3"].map(key).sort();
  expect(Object.keys(after.elements).filter((id) => !before.elements[id]).map((id) => after.elements[id]?.kind)).toEqual(["determination"]);
  expect(keys.every((id) => after.elements[id] !== undefined)).toBe(true);
  expect(keys.filter((id) => JSON.stringify(after.elements[id]) !== JSON.stringify(before.elements[id]))).toEqual(changed);
  expect(row(after, "a-c2")).toMatchObject({ placement: { position: { x: 107_200, y: -30_000 }, topLevelId: key("level") } });
  expect(row(after, "a-c3")).toMatchObject({ placement: { position: { x: 107_200, y: -25_500 }, topLevelId: key("level") } });
  expect(row(after, "a-f2")).toMatchObject({ placement: { position: { x: 107_200, y: -30_000 } } });
  expect(row(after, "a-f3")).toMatchObject({ placement: { position: { x: 107_200, y: -25_500 } } });
  expect(row(after, "a-b1")).toMatchObject({ placement: { start: { x: 100_000, y: -30_000 }, end: { x: 107_200, y: -30_000 } } });
  expect(dimension(after, "a")).toMatchObject({ values: [7200], orphaned: [] });
  expect(dimension(after, "b")).toEqual(dimension(before, "b"));
  expect(dimension(after, "a").item).toEqual(dimension(before, "a").item);
  expect(dimension(after, "a").labels).not.toEqual(dimension(before, "a").labels);
  const drawn = svg(after);
  expect(dimension(after, "a").labels.every((text) => drawn.includes(text))).toBe(true);
  expect(dimension(after, "b").labels.every((text) => drawn.includes(text))).toBe(true);

  const stale = await run(after, true, values);
  expect(stale.preview).toMatchObject({ status: "stopped", message: expect.stringContaining("no longer matches the reviewed layout") });
  expect(stale.model).toEqual(after);
  expect(stale.applied).toBeNull();

  const { [key("a-span")]: _missingWitness, ...elements } = before.elements;
  const lostDimension = { ...before, elements };
  const refused = await run(lostDimension, true, values);
  expect(refused.preview).toMatchObject({ status: "stopped", message: expect.stringContaining(key("a-span")) });
  expect(refused.model).toEqual(lostDimension);
  expect(refused.applied).toBeNull();
}, 120_000);
