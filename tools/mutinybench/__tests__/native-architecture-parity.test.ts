/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { MeshCache } from "@permitzip/bim-geometry";
import { danglingReferences, exportIfc, readStep } from "@permitzip/bim-ifc";
import { buildLinkedReferenceIndex, linkedSnapCandidates, setPartMeshProvider, type LinkedSurfaceSource, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { createBimToolServer, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, startInMemoryModelServer, starterModel } from "@permitzip/bim-mcp/local";
import { KIT_EXAMPLE_SOURCES, parseScriptOutput, sliceModel } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { serverProtocol } from "@permitzip/bim-sync";
import { toolById } from "../../../packages/bim-editor/src/editor/architecture/tools/catalog";
import { clickDraft, keyDraft, startDraft, type DraftContext } from "../../../packages/bim-editor/src/editor/architecture/tools/draft";

import { ofType, ref, refs } from "../../../packages/bim-ifc/__tests__/a13a-ifc-support";
import { nodeManifoldEngine } from "../../../packages/bim-geometry/testing/node-manifold";
import { addStarterBox, blankDraft, draftDefinition } from "../../../packages/bim-editor/src/editor/part-editor/draft";
import { modelInPlaceCommand } from "../../../packages/bim-editor/src/editor/part-editor/model-in-place";
import { inspectorSections, planParameterEdit } from "../../../packages/bim-editor/src/editor/inspector/parameter-model";
import { nearestLinkedWallFace, snapPoint } from "../../../packages/bim-editor/src/editor/placement";
import { connectEndToSideCommand } from "../../../packages/bim-editor/src/editor/run-grab";

const ROOT = resolve(__dirname, "../../..");
const LEVEL = "level-1";
const WALL_PREFIX = "parity-wall";
const WALL = "parity-wall-1";
const DOOR = "parity-door";
const READS = { kinds: ["level", "wall", "opening"] };

const source = (lines: readonly string[]) => [
  'import { defineScript, building, units } from "@permitzip/bim-script";',
  'export default defineScript({ kind: "layout", reads: { kinds: ["level", "wall", "opening"] }, parameters: {}, run(ctx) {',
  ...lines, '} });',
].join("\n");

const EDIT = source([
  'const wall = building.wall(ctx, { id: "parity-wall", level: "level-1", from: { x: units.ft(0), y: units.ft(0) },',
  '  to: { x: units.ft(16), y: units.ft(0) }, thickness: units.in(8), height: units.ft(9) });',
  'building.door(ctx, { id: "parity-door", wall, mark: "D1", along: units.ft(6), width: units.in(36), height: units.in(84), side: 1 });',
]);

const TOO_WIDE = source([
  'building.door(ctx, { id: "parity-door", wall: "parity-wall-1", mark: "D1", along: units.ft(8), width: units.ft(18), height: units.in(84), side: 1 });',
]);

function mustApply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function draftWall(start: ModelState): Command {
  const ctx: DraftContext = { elements: start.elements, levelId: LEVEL, newId: () => WALL_PREFIX, thicknessMm: 203.2, wallHeightMm: 2743.2 };
  const draft = startDraft(toolById("wall")!);
  const a = clickDraft(draft, ctx, { x: 0, y: 0 }, []);
  const b = clickDraft(a.draft, ctx, { x: 4876.8, y: 0 }, []);
  const step = keyDraft(b.draft, ctx, "Enter", null);
  if (a.command || b.command || !step.command) throw new Error("The editor did not finish one drawn wall.");
  return step.command;
}

function draftDoor(model: ModelState, widthMm: number, x: number) {
  const ctx: DraftContext = { elements: model.elements, levelId: LEVEL, newId: () => DOOR,
    openingSize: { widthMm, heightMm: 2133.6 } };
  return clickDraft(startDraft(toolById("door")!), ctx, { x, y: 0 }, [WALL]);
}

function runner() {
  return new LocalScriptRunner({ repoRoot: ROOT, limits: { memoryMb: 512, wallMs: 20_000, outputBytes: 2 * 1024 * 1024 } });
}

async function runDirect(r: LocalScriptRunner, model: ModelState, script: string, reads: Parameters<typeof sliceModel>[1] = READS, linkedSources: readonly LinkedSurfaceSource[] = []) {
  return r.run({ source: script, scriptHash: "sha256:" + createHash("sha256").update(script).digest("hex"),
    values: {}, slice: sliceModel(model, reads, [], serverProtocol().features, {}, { linkedSources }) });
}

async function answer(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(JSON.stringify(result.content));
  const content = result.content as readonly { readonly type: string; readonly text?: string }[];
  return JSON.parse(content.find((part) => part.type === "text")?.text ?? "{}");
}

async function withSurface<T>(seed: ModelState, machine: LocalScriptRunner,
  go: (client: Client, model: ReturnType<typeof startInMemoryModelServer>) => Promise<T>, linkedSources?: readonly LinkedSurfaceSource[]): Promise<T> {
  const model = startInMemoryModelServer({ seededModelsOnly: true });
  const client = new Client({ name: "mutiny-native-architecture-parity", version: "1.0.0" });
  const host = createLocalHost({ server: model, repoRoot: ROOT, runner: machine, approve: "auto",
    ...(linkedSources ? { linkedSurfaces: async () => ({ sources: linkedSources, note: null }) } : {}) });
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS });
  try {
    await model.seed(seed);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    return await go(client, model);
  } finally {
    await client.close();
    await server.close();
    host.dispose();
    await model.close();
  }
}

function exactIfc(model: ModelState) {
  return exportIfc({ model, project: { id: "synthetic-parity", name: "Synthetic architecture parity", number: "T-1" },
    timeStamp: "2026-01-01T00:00:00Z" }).text;
}

beforeAll(() => installFirstPartyAddOns());

test("imperial script dimensions and the editor's wall and door inputs produce the same saved intent and IFC", async () => {
  const start = starterModel("architecture-surface-parity");
  const drawn = mustApply(start, draftWall(start));
  const door = draftDoor(drawn, 914.4, 1828.8);
  if (!door.command) throw new Error("The editor did not place the door.");
  const editor = mustApply(drawn, door.command);
  const machine = runner();
  const direct = await runDirect(machine, start, EDIT);
  if (!direct.ok) throw new Error(direct.message);
  const output = parseScriptOutput(direct.output);
  if (output.kind !== "edits") throw new Error("Expected editable building output.");
  const kit = output.batches.reduce(mustApply, start);

  await withSurface(start, machine, async (client, model) => {
    const request = { script: { source: EDIT }, model_id: start.modelId };
    expect(await answer(client, "bim_check_output", request)).toMatchObject({ status: "ok", findings: [] });
    const preview = await answer(client, "bim_run_script", request);
    expect(preview).toMatchObject({ status: "previewed", changes: { creates: 2, edits: 0, deletes: 0 } });
    expect(await model.head(start.modelId)).toEqual(start);
    expect(await answer(client, preview.apply_with.tool, preview.apply_with.args)).toMatchObject({ status: "saved" });
    const applied = await model.head(start.modelId);
    if (!applied) throw new Error("Expected a saved model.");
    for (const result of [editor, kit, applied]) {
      expect(Object.keys(result.elements).filter((id) => !start.elements[id]).sort()).toEqual([DOOR, WALL]);
      expect(result.elements[LEVEL]).toEqual(start.elements[LEVEL]);
      expect(result.elements[WALL]).toMatchObject({ kind: "wall", start: { x: 0, y: 0 }, end: { x: 4876.8, y: 0 },
        thickness: 203.2, height: 2743.2 });
      expect(result.elements[DOOR]).toMatchObject({ kind: "opening", openingType: "door", hostId: WALL, mark: "D1",
        width: 914.4, height: 2133.6, offset: 1828.8 });
    }
    const ifc = exactIfc(editor);
    expect(ifc).toContain("IFCRELVOIDSELEMENT");
    expect(ifc).toContain("IFCRELFILLSELEMENT");
    expect(exactIfc(kit)).toBe(ifc);
    expect(exactIfc(applied)).toBe(ifc);
    expect(Number(applied.revision)).toBe(Number(start.revision) + 1);
  });
}, 120_000);

test("an overwide door is refused without a saved change on the editor, runner or MCP surface", async () => {
  const empty = starterModel("architecture-refusal-parity");
  const start = mustApply(empty, draftWall(empty));
  const step = draftDoor(start, 5486.4, 2438.4);
  expect(step.command).toBeNull();
  expect(step.draft.aim).toMatchObject({ ok: false, reason: expect.stringContaining("doesn't fit") });
  const machine = runner();
  const direct = await runDirect(machine, start, TOO_WIDE);
  expect(direct).toMatchObject({ ok: false, code: "step_refused", kernel_code: "invalid_value", element_ids: [WALL] });

  await withSurface(start, machine, async (client, model) => {
    const request = { script: { source: TOO_WIDE }, model_id: start.modelId };
    const preview = await answer(client, "bim_run_script", request);
    expect(preview).toMatchObject({ status: "stopped", code: "step_refused", kernel_code: "invalid_value", element_ids: [WALL], nothing_changed: true });
    expect(preview).not.toHaveProperty("apply_with");
    expect(await model.head(start.modelId)).toEqual(start);
    expect(start.elements[DOOR]).toBeUndefined();
  });
}, 120_000);

test.each([{ x: 0, offset: 457.2 }, { x: 4876.8, offset: 4419.6 }])("editor placement clamps fractional door widths inside either wall end", ({ x, offset }) => {
  const empty = starterModel("architecture-end-parity");
  const wall = mustApply(empty, draftWall(empty));
  const result = draftDoor(wall, 914.4, x);
  expect(result.draft.aim).toMatchObject({ ok: true, hostId: WALL, s: expect.closeTo(offset, 7) });
  if (!result.command) throw new Error("The editor did not place the door.");
  const placed = mustApply(wall, result.command);
  expect(placed.elements[DOOR]).toMatchObject({ hostId: WALL, offset: expect.closeTo(offset, 7) });
});

const partSource = (body: string) => `
import { defineScript, equipment, parts, units } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
  ${body}
} });`;

const AUTHOR = partSource(`
  const p = parts.part("Witness", { type: "Standard", category: "generic" });
  p.box({
    length: p.param("length", { label: "Length", value: units.in(36) }),
    width: p.param("width", { label: "Width", value: units.in(24) }),
    height: p.param("height", { label: "Height", value: units.in(24) }),
  });
  ctx.edit({ type: "save_part_types", types: [{ typeId: "witness.standard", definition: p.build() }] });
  equipment.place(ctx, { id: "target", type: "witness.standard", level: "level-1", at: { x: units.ft(6), y: units.ft(10) } });`);
const FLEX = partSource('ctx.edit({ type: "set_parameters", id: "target", scope: "type", values: { length: 1371.6 } });');

function editorPart(start: ModelState) {
  // Pin only the generated family id. The editor creates its own reference
  // planes, constrained sketch, extrusion and sizes table independently.
  const definition = draftDefinition(addStarterBox(blankDraft("Witness", "generic")).draft);
  if (!definition.model) throw new Error("Missing editor geometry.");
  const command = modelInPlaceCommand({ ...definition, model: { ...definition.model, id: "witness" } },
    { levelId: LEVEL, levelName: "Level 1", at: { x: 1828.8, y: 3048 } }, "target");
  if (typeof command === "string") throw new Error(command);
  return mustApply(start, command);
}

function editorFlex(model: ModelState) {
  const part = model.elements.target, type = model.elements["witness.standard"];
  if (part?.kind !== "part" || type?.kind !== "part_type") throw new Error("Missing native part.");
  const fields = inspectorSections(type.definition, [], { part, elements: model.elements }).flatMap(s => s.parameters);
  const plan = planParameterEdit(type.definition, part, fields, { length: "4.5" }, "type");
  if ("problem" in plan) throw new Error(plan.problem);
  expect(plan.values.length).toBeCloseTo(1371.6, 6);
  return mustApply(model, { type: "set_parameters", id: part.id, scope: "type", values: plan.values });
}

function partIfc(model: ModelState, length: number) {
  expect(model.elements.target).toMatchObject({ kind: "part", typeId: "witness.standard", levelId: LEVEL, position: { x: 1828.8, y: 3048 } });
  expect(model.elements["witness.standard"]).toMatchObject({ kind: "part_type", definition: { typeValues: {
    length: expect.closeTo(length, 6), width: expect.closeTo(609.6, 6), height: expect.closeTo(609.6, 6),
  } } });
  const result = exportIfc({ model, project: { id: "parity", name: "Parity" }, timeStamp: "2026-01-01T00:00:00Z" });
  expect(result.report.warnings).toEqual([]);
  const file = readStep(result.text);
  expect(danglingReferences(file)).toEqual([]);
  const one = (name: string) => {
    const rows = ofType(file, name);
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };
  const proxy = one("IFCBUILDINGELEMENTPROXY"), type = one("IFCBUILDINGELEMENTPROXYTYPE");
  const typed = one("IFCRELDEFINESBYTYPE"), containment = one("IFCRELCONTAINEDINSPATIALSTRUCTURE");
  expect(refs(typed, 4)).toEqual([proxy.id]);
  expect(ref(typed, 5)).toBe(type.id);
  expect(refs(containment, 4)).toEqual([proxy.id]);
  expect(ref(containment, 5)).toBe(one("IFCBUILDINGSTOREY").id);
  expect(result.text).toContain("IFCCARTESIANPOINT((1828.8,3048.,0.))");
  expect(result.text).toContain("IFCLENGTHMEASURE(" + length + ")");
  const set = one("IFCTRIANGULATEDFACESET");
  expect(set.args[2]).toEqual({ kind: "enum", value: "T" });
  expect(set.args[3]?.kind === "list" && set.args[3].items).toHaveLength(12);
  const points = one("IFCCARTESIANPOINTLIST3D");
  expect(ref(set, 0)).toBe(points.id);
  const list = points.args[0];
  if (list?.kind !== "list") throw new Error("No mesh vertices.");
  const actual = list.items.map(row => row.kind === "list" ? row.items.map(c => c.kind === "number" ? c.value : null) : []);
  const expected = [-length / 2, length / 2].flatMap(x => [-304.8, 304.8].flatMap(y => [0, 609.6].map(z => [x, y, z])));
  expect(actual).toHaveLength(8);
  expect(actual).toEqual(expect.arrayContaining(expected));
  return result.text;
}

test("a constrained editor box and an independent kit box flex to identical closed IFC bodies across all three surfaces", async () => {
  const start = starterModel("parity");
  const machine = runner();
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
  try {
    await withSurface(start, machine, async (client, model) => {
      let editor = start, direct = start, saved = start;
      for (const [source, intent, length] of [[AUTHOR, editorPart, 914.4], [FLEX, editorFlex, 1371.6]] as const) {
        editor = intent(editor);
        const run = await runDirect(machine, direct, source, { all: true });
        if (!run.ok) throw new Error(run.message);
        const output = parseScriptOutput(run.output);
        if (output.kind !== "edits") throw new Error("Expected editable part output.");
        direct = output.batches.reduce(mustApply, direct);
        const request = { script: { source }, model_id: start.modelId };
        expect(await answer(client, "bim_check_output", request)).toMatchObject({ status: "ok", findings: [] });
        const preview = await answer(client, "bim_run_script", request);
        expect(preview).toMatchObject({ status: "previewed", changes: { deletes: 0 } });
        expect(await model.head(start.modelId)).toEqual(saved);
        expect(await answer(client, preview.apply_with.tool, preview.apply_with.args)).toMatchObject({ status: "saved" });
        const current = await model.head(start.modelId);
        if (!current) throw new Error("Missing saved part.");
        expect(current.revision).toBe(saved.revision + 1);
        saved = current;
        const expected = partIfc(editor, length);
        expect(partIfc(direct, length)).toBe(expected);
        expect(partIfc(saved, length)).toBe(expected);
      }
    });
  } finally {
    setPartMeshProvider(null);
  }
}, 120_000);

test("linked wall station and outward rotation agree on either side, on the face, inside it, and out of reach", async () => {
  const start = starterModel("linked-station");
  const linked = [{ modelId: "station-example", label: "Example", revision: "v1", elements: [
    { globalId: "north", name: "North", kind: "wall", ifcClass: "IfcWall", box: [0, 0, 0, 6000, 203.2, 3000] },
  ] }] as const;
  const index = buildLinkedReferenceIndex(linked);
  const expected = [300, 203.2, 170, -80, 800].map(y => {
    const at = { x: 1828.8, y };
    const nearby = linkedSnapCandidates(index, { at, reachMm: 450, zMm: 1200 });
    const face = nearestLinkedWallFace(at, nearby);
    if (y === 800) {
      expect(face).toBeNull();
      return { status: "no_linked_wall_in_range" };
    }
    const position = { x: 1828.8, y: y < 0 ? 0 : 203.2 };
    const rotationDeg = y < 0 ? 180 : 0;
    expect(face).toMatchObject({ position, rotationDeg });
    if (y === 203.2) expect(snapPoint(at, [], null, undefined, nearby)).toMatchObject({ kind: "linked", point: position });
    return { position, rotationDeg, model: "station-example", id: "north" };
  });
  const source = KIT_EXAMPLE_SOURCES["linked-wall-station"]!;
  const machine = runner();
  const direct = await runDirect(machine, start, source, { linked: true }, linked);
  if (!direct.ok) throw new Error(direct.message);
  const output = parseScriptOutput(direct.output);
  if (output.kind !== "edits") throw new Error("Expected a read-only layout.");
  expect(output.batches).toEqual([]);
  expect(output.report?.map(r => r.value)).toEqual(expected);
  await withSurface(start, machine, async (client, model) => {
    const request = { model_id: start.modelId, script: { source } };
    expect(await answer(client, "bim_check_output", request)).toMatchObject({ status: "ok" });
    const response = await answer(client, "bim_run_script", request);
    expect(response.status).toBe("reported");
    expect(response.report).toEqual(output.report);
    expect(response).not.toHaveProperty("apply_with");
    expect(await model.head(start.modelId)).toEqual(start);
  }, linked);
}, 120_000);

test.each([0, 970])("the editor, kit and MCP agree on a branch with %i mm lateral skew", async (skew) => {
  const base = { type: "route_run", levelId: LEVEL, domain: "pipe", elevationMm: 2700,
    system: { id: "water", kind: "domestic_cold_water" } } as const;
  const main = mustApply(starterModel("water-parity"), { ...base, idPrefix: "main",
    size: { shape: "pipe", material: "copper", nominalMm: 50.8 }, points: [{ x: 0, y: 1000 }, { x: 3000, y: 1000 }] });
  const start = mustApply(main, { ...base, idPrefix: "br",
    size: { shape: "pipe", material: "copper", nominalMm: 25.4 }, points: [{ x: 1500, y: 0 }, { x: 1500 + skew, y: 970 }] });
  const trunk = start.elements["main-s1"];
  if (trunk?.kind !== "run_segment") throw new Error("Missing trunk.");
  const command = connectEndToSideCommand(start, "br-s1", "end", trunk, "tap");
  if (!command) throw new Error("Missing editor side connection.");
  const editor = withUpgradePolicy(() => true, () => executeCommand(start, command));
  const source = `import { defineScript, routes } from "@permitzip/bim-script";
    export default defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run(ctx) {
      routes.continueToSide(ctx, { segment: "br-s1", end: "end", trunk: "main-s1", id: "tap" });
    } });`;
  const machine = runner();
  const direct = await runDirect(machine, start, source, { all: true });
  await withSurface(start, machine, async (client, model) => {
    const request = { model_id: start.modelId, script: { source } };
    expect(await answer(client, "bim_check_output", request)).toMatchObject({ status: "ok" });
    const preview = await answer(client, "bim_run_script", request);
    expect(await model.head(start.modelId)).toEqual(start);
    if (skew) {
      expect(editor.ok).toBe(false);
      if (editor.ok) throw new Error("Unexpected skew connection.");
      const refusal = { code: "step_refused", kernel_code: editor.error.code, element_ids: editor.error.elementIds };
      expect(refusal.kernel_code).toBe("unsupported_geometry");
      expect(refusal.element_ids).toContain("br-s1");
      expect(direct).toMatchObject({ ok: false, ...refusal });
      expect(preview).toMatchObject({ status: "stopped", ...refusal, nothing_changed: true });
      expect(preview).not.toHaveProperty("apply_with");
      return;
    }
    if (!editor.ok || !direct.ok) throw new Error("Square connection refused.");
    const output = parseScriptOutput(direct.output);
    if (output.kind !== "edits") throw new Error("Expected routing edits.");
    const kit = output.batches.reduce(mustApply, start);
    expect(preview.status).toBe("previewed");
    expect(await answer(client, preview.apply_with.tool, preview.apply_with.args)).toMatchObject({ status: "saved" });
    const saved = await model.head(start.modelId);
    if (!saved) throw new Error("Missing saved pipe network.");
    expect(saved.revision).toBe(start.revision + 1);
    for (const result of [editor.model, kit, saved]) {
      expect(result.elements["br-s1"]).toMatchObject({ kind: "run_segment", links: { end: { elementId: expect.any(String) } } });
      expect(Object.values(result.elements).filter(e => e.kind === "run_fitting" && e.host?.segmentId === trunk.id)).toHaveLength(1);
      expect(exactIfc(result)).toBe(exactIfc(editor.model));
    }
  });
}, 120_000);
