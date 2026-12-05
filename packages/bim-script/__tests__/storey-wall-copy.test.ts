import { DEFAULT_SETTINGS, asRevision, commandSchema, executeCommand, withUpgradePolicy, type Command, type CreateCommand, type ModelState } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, type StoreyWallCopyReview, type StoreyWallCopySpec } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";

const features = serverProtocol().features;
const spec = { sourceLevelId: "L1", targetLevelId: "L2", wall: { sourceId: "wall-in", copyId: "wall-up" },
  openings: [{ sourceId: "door-in", copyId: "door-up" }] };

function apply(m: ModelState, cmd: Command): ModelState {
  const parsed = commandSchema.parse(cmd);
  const r = withUpgradePolicy(() => true, () => executeCommand(m, parsed));
  if (!r.ok) throw new Error(r.error.message);
  return { ...r.model, revision: asRevision(Number(m.revision) + 1) };
}

function wall(id: string, levelId: string, y: number): Extract<CreateCommand, { type: "create_element" }> {
  return { type: "create_element", kind: "wall", elementId: id, levelId,
    placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } }, size: { thicknessMm: 200, heightMm: 3100 } };
}

function fixture(): ModelState {
  let m: ModelState = { modelId: "storey-copy-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = apply(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = apply(m, { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 });
  m = apply(m, { type: "create_element_type", typeId: "wall-type", name: "Synthetic stud wall", forKinds: ["wall"], values: { "architecture.is_external": false } });
  m = apply(m, { type: "create_element_type", typeId: "door-type", name: "Synthetic door", forKinds: ["opening"] });
  m = apply(m, { ...wall("wall-in", "L1", 0), typeId: "wall-type", baseOffsetMm: 50, values: { mark: "W-base", "architecture.load_bearing": false } });
  m = apply(m, wall("other-wall", "L1", 4500));
  m = apply(m, { type: "create_hosted", kind: "opening", elementId: "door-in", hostId: "wall-in", typeId: "door-type", openingType: "door",
    mark: "D-01", s: 2000, side: -1, size: { widthMm: 900, heightMm: 2000 }, values: { "architecture.door_handing": "LHR" } });
  m = apply(m, { type: "create_hosted", kind: "opening", elementId: "win-in", hostId: "wall-in", openingType: "window",
    mark: "W-01", s: 4000, side: 1, size: { widthMm: 950, heightMm: 1200 }, values: { "opening.sill_mm": 850 } });
  m = apply(m, { type: "create_hosted", kind: "opening", elementId: "other-door", hostId: "other-wall", openingType: "door",
    mark: "D-02", s: 2000, side: 1, size: { widthMm: 900, heightMm: 2000 } });
  m = apply(m, { type: "create_group", groupId: "existing-assembly", name: "Keep the source group" });
  return apply(m, { type: "assign_elements_to_group", groupId: "existing-assembly", ids: ["wall-in", "door-in"] });
}

async function run(m: ModelState, copySpec: StoreyWallCopySpec, partial = false, edited = false) {
  const script = defineScript({ kind: "layout", reads: { levels: true,
    kinds: partial ? ["wall", "opening"] : ["wall", "opening", "part", "element_type", "drawing_item", "view", "organization"] }, parameters: {},
    run(ctx) {
      if (edited) building.level(ctx, { name: "Temporary level", id: "working-level", elevation: { kind: "length", value: 9 } });
      ctx.report("Wall copy", building.storeyWallCopy(ctx, copySpec));
    } });
  const result = await runScript(script, { slice: sliceModel(m, script.manifest.reads, [], features), values: {}, scriptHash: "storey-wall-copy-test" });
  if (result.kind !== "edits" || !result.report?.length) throw new Error("Expected a storey copy report.");
  return { result, report: result.report[0]!.value as unknown as StoreyWallCopyReview };
}

it("previews an exact wall and door remap, leaves the omitted window and group, and stages only those copies", async () => {
  const m = fixture();
  const before = JSON.stringify(m);
  const expected = { modelId: m.modelId, revision: m.revision };
  const preview = await run(m, { ...spec, expected });
  expect(preview.result.steps).toBe(0);
  expect(preview.report).toMatchObject({ status: "previewed", snapshot: expected, sourceLevelId: "L1", targetLevelId: "L2",
    wall: { sourceId: "wall-in", copyId: "wall-up", sharedTypeId: "wall-type", baseAboveLevel: { kind: "length", value: 0.05 }, markCleared: true },
    openings: [{ sourceId: "door-in", copyId: "door-up", fromHostId: "wall-in", toHostId: "wall-up", sharedTypeId: "door-type", station: { kind: "length", value: 2 }, markCleared: true }],
    omitted: { total: 2, shown: [{ kind: "collection_group", id: "existing-assembly" }, { kind: "unselected_opening", id: "win-in" }] },
  });
  expect(JSON.stringify(m)).toBe(before);
  const stage = await run(m, { ...spec, expected, stage: true });
  expect(stage.report.status).toBe("staged");
  expect(stage.result.steps).toBe(2);
  const next = apply(m, stage.result.batches[0]!);
  expect(Object.keys(next.elements).filter((id) => !m.elements[id]).sort()).toEqual(["door-up", "wall-up"]);
  for (const [id, original] of Object.entries(m.elements)) expect(next.elements[id]).toEqual(original);
  expect(next.elements["wall-up"]).toMatchObject({ typeId: "wall-type", height: 3100, thickness: 200,
    placement: { levelId: "L2", startOffsetMm: 50, endOffsetMm: 50 }, values: { "architecture.load_bearing": false } });
  expect(next.elements["wall-up"]).not.toHaveProperty("values.mark");
  expect(next.elements["wall-up"]).not.toHaveProperty("groupId");
  expect(next.elements["door-up"]).toMatchObject({ hostId: "wall-up", mark: "", typeId: "door-type", width: 900, offset: 2000,
    values: { "host.side": -1, "architecture.door_handing": "LHR" } });
  expect(next.connections).toEqual(m.connections);
});

it("can copy a wall only or the entire explicitly selected set, without discovering openings to copy", async () => {
  const m = fixture();
  const wallOnly = await run(m, { ...spec, openings: [], stage: true });
  expect(wallOnly.report).toMatchObject({ status: "staged", openings: [], omitted: { total: 3 } });
  expect(wallOnly.result.steps).toBe(1);
  const pair = { sourceId: "win-in", copyId: "win-up" };
  const both = await run(m, { ...spec, openings: [...spec.openings, pair], stage: true });
  expect(both.report).toMatchObject({ status: "staged", omitted: { total: 1 } });
  expect(both.result.steps).toBe(3);
  const after = apply(m, both.result.batches[0]!);
  expect(after.elements["win-up"]).toMatchObject({ hostId: "wall-up", offset: 4000, width: 950, height: 1200, values: { "opening.sill_mm": 850 } });
});

it("refuses occupied destination, missing host, wrong level, hidden destinations and stale selections", async () => {
  const m = fixture();
  const taken = apply(m, wall("on-target", "L2", 0));
  const attempts = [
    await run(taken, { ...spec, stage: true }),
    await run(m, { ...spec, openings: [{ sourceId: "other-door", copyId: "door-up" }], stage: true }),
    await run(m, { ...spec, sourceLevelId: "Level 1", stage: true }),
    await run(m, { ...spec, targetLevelId: "L1", stage: true }),
    await run(m, { ...spec, wall: { ...spec.wall, copyId: "win-in" }, stage: true }),
    await run(m, { ...spec, expected: { modelId: m.modelId, revision: 1 }, stage: true }),
    await run(m, { ...spec, stage: true }, true),
  ];
  expect(attempts.map(({ report }) => report.status)).toEqual(["refused", "refused", "refused", "refused", "refused", "not_checked", "not_checked"]);
  expect(attempts.every(({ result }) => result.steps === 0)).toBe(true);
  expect((await run(m, spec, false, true)).report).toMatchObject({ status: "not_checked", message: expect.stringMatching(/other edits/) });
});

it("does not infer a destination for a top-tied wall or a phased assembly", async () => {
  const m = fixture();
  const tied = apply(m, { ...wall("wall-tied", "L1", 8200), topLevelId: "L2", size: { thicknessMm: 200 } });
  const report = await run(tied, { ...spec, wall: { sourceId: "wall-tied", copyId: "new-wall" }, openings: [], stage: true });
  expect(report.report).toMatchObject({ status: "refused", message: expect.stringMatching(/fixed-height/) });
  expect(report.result.steps).toBe(0);
  const source = m.elements["wall-in"];
  if (source?.kind !== "wall") throw new Error("Expected a native wall.");
  const phased = { ...m, elements: { ...m.elements, [source.id]: { ...source, phaseCreated: "existing" } } };
  const phasedReport = await run(phased, { ...spec, stage: true });
  expect(phasedReport.report).toMatchObject({ status: "refused", message: expect.stringMatching(/phase/) });
  expect(phasedReport.result.steps).toBe(0);
});
