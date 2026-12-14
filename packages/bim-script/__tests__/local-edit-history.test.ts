/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, partMesh, setPartMeshProvider, type ModelState } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { InMemoryCommitStore, SERVER_FEATURES, Sequencer } from "@permitzip/bim-sync";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { defineScript, equipment, parts, runScript, sliceModel, units, type ScriptContext } from "../src";

const initial: ModelState = { modelId: "trial", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const run = (fn: (ctx: ScriptContext) => void) => runScript(defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run: fn }),
  { slice: sliceModel(initial, { all: true }, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:trial" });
const level = (ctx: ScriptContext, id: string) => ctx.edit({ type: "create_level", levelId: id, name: id, elevationMm: id === "A" ? 0 : 3000 });

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

it("restores the working copy, notes and reports and keeps the remaining approved batch undoable by its author", async () => {
  const output = await run(ctx => {
    level(ctx, "A");
    ctx.history.begin();
    level(ctx, "B");
    ctx.note({ publicNote: "discard" });
    ctx.report("discard", true);
    expect(ctx.model.find("B")).toBeDefined();
    ctx.history.commit();
    ctx.history.undo();
    expect(ctx.model.find("B")).toBeUndefined();
    expect(ctx.model.find("A")).toBeDefined();
  });
  if (output.kind !== "edits" || !output.batches[0]) throw new Error("Missing edit batch");
  expect(output.steps).toBe(1);
  expect(output.report).toBeUndefined();
  expect(output.publicNote).toBeUndefined();
  const sequencer = await Sequencer.start(new InMemoryCommitStore(initial));
  const actor = { id: "lee", name: "Lee", kind: "human" as const };
  expect(await sequencer.submit({ baseRevision: asRevision(0), idempotencyKey: "save", actor, command: output.batches[0] })).toMatchObject({ status: "committed" });
  expect(Object.keys((await sequencer.head()).elements)).toEqual(["A"]);
  expect(await sequencer.submit({ baseRevision: asRevision(1), idempotencyKey: "undo", actor, command: { type: "undo", revision: 1 } })).toMatchObject({ status: "committed" });
  expect((await sequencer.head()).elements).toEqual({});
});

it("refuses an unclosed trial, a missing checkpoint and rollback across later edits", async () => {
  await expect(run(ctx => ctx.history.begin())).rejects.toThrow("still open");
  await expect(run(ctx => ctx.history.undo())).rejects.toThrow("No local trial");
  await expect(run(ctx => { ctx.history.begin(); ctx.history.commit(); level(ctx, "A"); ctx.history.undo(); })).rejects.toThrow("Later edits");
});

it("places an inline type, reuses it and refuses a conflicting definition", async () => {
  const mm = units.mm;
  const device = (depth: number) => parts.part("Pull station", { type: "Synthetic", category: "electrical_device", hosting: "wall_face" })
    .box({ length: mm(110), width: mm(depth), height: mm(140) }, { y: mm(depth / 2) }).build();
  const definition = device(60);
  const corners = Array.from(partMesh(definition).positions).filter((_, i) => i % 3 === 1);
  expect(Math.min(...corners)).toBeCloseTo(0);
  expect(Math.max(...corners)).toBeCloseTo(60);
  const output = await run(ctx => {
    level(ctx, "A");
    const place = (x: number, def = definition) => equipment.place(ctx, { level: "A", type: "sample.pull", definition: def, at: { x: mm(x), y: mm(0) } });
    place(0);
    place(500);
    expect(() => place(1000, device(80))).toThrow("different part type");
  });
  expect(output).toMatchObject({ kind: "edits", steps: 3 });
});
