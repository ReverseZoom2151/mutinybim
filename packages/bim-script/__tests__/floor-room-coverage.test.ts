/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, floorRoomCoverage, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, runScript, sliceModel, units, type FloorAreaBudgetInput, type FloorRoomCoverage, type ScriptDefinition } from "../src";

const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

const rect = (x0: number, x1: number, y0 = 0, y1 = 2000) => [
  { x: units.mm(x0), y: units.mm(y0) }, { x: units.mm(x1), y: units.mm(y0) },
  { x: units.mm(x1), y: units.mm(y1) }, { x: units.mm(x0), y: units.mm(y1) },
];

async function seed(): Promise<ModelState> {
  const empty: ModelState = { modelId: "coverage", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "ground", name: "Ground", elevation: units.mm(0) });
      const above = building.level(ctx, { id: "above", name: "Above", elevation: units.mm(4000) });
      building.floor(ctx, { id: "floor", level, points: rect(0, 10000), thickness: units.mm(200) });
      building.floor(ctx, { id: "with-hole", level, points: rect(0, 10000), holes: [rect(8000, 9000, 450, 1600)], thickness: units.mm(200) });
      building.room(ctx, { id: "room-a", level, name: "Office", number: "101", outline: rect(-2000, 6000) });
      building.room(ctx, { id: "room-b", level, name: "Library", number: "102", outline: rect(4000, 8000) });
      building.room(ctx, { id: "on-other-level", level: above, name: "Upstairs", number: "201", outline: rect(0, 10000) });
      building.room(ctx, { id: "only-touches", level, name: "Outside", number: "103", outline: rect(10000, 12000) });
      building.room(ctx, { id: "triangle", level, name: "Triangle", number: "104", outline: rect(0, 4000).slice(0, 3) });
      building.space(ctx, { id: "space-c", level, name: "Zone", number: "105", outline: rect(4500, 5500) });
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features: SERVER_FEATURES, pictures: false, onAfterEdits(model) { built = model; } });
  if (!checked.ok || !built) throw new Error("The coverage fixture didn't build.");
  return built;
}

async function run(model: ModelState, slabId: string, roomIds: string[], ids = [slabId, ...roomIds], levels = true): Promise<FloorRoomCoverage> {
  const script = defineScript({
    kind: "layout",
    reads: { ids, levels },
    parameters: {},
    run(ctx) {
      ctx.report("Floor coverage for the supplied rooms", building.floorRoomCoverage(ctx, slabId, roomIds));
    },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected an edit-capable script's report.");
  expect(output.batches).toEqual([]);
  const result = output.report?.[0]?.value;
  if (!result) throw new Error("No coverage report.");
  return result as FloorRoomCoverage;
}

let model: ModelState;
beforeAll(async () => { model = await seed(); });

it("reports scoped unclaimed and multiply claimed areas, clipping at the floor edge and not repeating a room ID", async () => {
  const result = await run(model, "floor", ["room-b", "room-a", "room-a", "on-other-level", "only-touches"]);
  expect(result).toMatchObject({
    status: "checked", scope: "supplied_rooms_only", slabId: "floor", levelId: "ground",
    checkedRoomIds: ["room-a", "room-b"],
    excluded: [{ roomId: "on-other-level", code: "other_level" }, { roomId: "only-touches", code: "outside" }],
    floorArea: { kind: "area", value: 20 }, coveredArea: { kind: "area", value: 16 },
    unclaimed: { area: { kind: "area", value: 4 }, regionCount: 1, regions: [{ min: { x: { kind: "length", value: 8 } }, max: { x: { kind: "length", value: 10 } }, roomIds: [] }] },
    overlap: { area: { kind: "area", value: 4 }, regionCount: 1, regions: [{ min: { x: { kind: "length", value: 4 } }, max: { x: { kind: "length", value: 6 } }, roomIds: ["room-a", "room-b"] }] },
  });
});

it("counts a triply claimed region once and identifies the three owners", async () => {
  const result = await run(model, "floor", ["space-c", "room-b", "room-a"]);
  expect(result).toMatchObject({
    status: "checked", coveredArea: { value: 16 },
    overlap: { area: { value: 4 }, regionCount: 3, regions: [{ roomIds: ["room-a", "room-b"] }, { roomIds: ["room-a", "room-b", "space-c"] }, { roomIds: ["room-a", "room-b"] }] },
  });
});

it("only reports full unclaimed area when all named rooms can be ruled out", async () => {
  expect(await run(model, "floor", ["on-other-level", "only-touches"])).toMatchObject({
    status: "checked", coveredArea: { value: 0 }, unclaimed: { area: { value: 20 } }, overlap: { area: { value: 0 } },
  });
  const missing = await run(model, "floor", ["room-a", "room-b"], ["floor", "room-a"]);
  expect(missing).toMatchObject({ status: "not_checked", excluded: [{ roomId: "room-b", code: "missing" }] });
  expect(missing).not.toHaveProperty("unclaimed");
});

it("does not substitute rectangles for triangular rooms or slab voids", async () => {
  expect(await run(model, "floor", ["room-a", "triangle"])).toMatchObject({
    status: "not_checked", excluded: [{ roomId: "triangle", code: "unsupported" }],
  });
  expect(await run(model, "with-hole", ["room-a"])).toMatchObject({
    status: "not_checked", reason: expect.stringContaining("without holes"),
  });
});

it("does not silently match a missing or ambiguous legacy room level", async () => {
  expect(await run(model, "floor", ["room-a"], undefined, false)).toMatchObject({
    status: "not_checked", reason: expect.stringContaining("reads.levels"),
  });
  const ground = model.elements.ground;
  if (ground?.kind !== "level") throw new Error("Missing level.");
  const duplicate = { ...ground, id: asElementId("duplicate-ground") };
  const ambiguous = { ...model, elements: { ...model.elements, [duplicate.id]: duplicate } };
  expect(await run(ambiguous, "floor", ["room-a"])).toMatchObject({
    status: "not_checked", excluded: [{ roomId: "room-a", code: "unsupported", reason: expect.stringContaining("ambiguous") }],
  });
});

it("leaves an opened room's last known outline out of coverage evidence", async () => {
  const prior = model.elements["space-c"];
  if (prior?.kind !== "space" || prior.bounds.kind !== "outline" || !prior.levelId) throw new Error("No space fixture.");
  const stale: ModelState = { ...model, elements: {
    ...model.elements,
    [prior.id]: {
      ...prior,
      bounds: { kind: "bounded", outline: prior.bounds.outline, boundary: [], seed: { x: 5000, y: 1000 }, levelId: prior.levelId, open: { near: { x: 4500, y: 0 } } },
    },
  } };
  const result = await run(stale, "floor", ["room-a", prior.id]);
  expect(result).toMatchObject({ status: "not_checked", excluded: [{ roomId: prior.id, code: "open" }] });
  expect(result).not.toHaveProperty("overlap");
});

it("keeps totals beyond the region sample limit and refuses an oversized room read", () => {
  const slab = model.elements.floor;
  const room = model.elements["room-a"];
  if (slab?.kind !== "slab" || room?.kind !== "room") throw new Error("No coverage fixture.");
  const ids = Array.from({ length: 64 }, (_, i) => `room-${i}`);
  const rooms = new Map(ids.map((id, i) => {
    const minX = 100 + 150 * i, maxX = minX + 50;
    return [id, { ...room, id: asElementId(id), outline: [
      { x: minX, y: 0 }, { x: maxX, y: 0 }, { x: maxX, y: 2000 }, { x: minX, y: 2000 },
    ] }];
  }));
  const find = (id: string) => id === "floor" ? slab : rooms.get(id);
  const levels = Object.values(model.elements).filter((el) => el.kind === "level");
  const result = floorRoomCoverage(find, "floor", ids, levels);
  expect(result).toMatchObject({ status: "checked", unclaimed: { regionCount: 65 }, overlap: { regionCount: 0 } });
  if (result.status !== "checked") throw new Error(result.reason);
  expect(result.unclaimed.regions).toHaveLength(64);
  expect(result.unclaimed.area.value).toBeCloseTo(13.6);
  expect(floorRoomCoverage(find, "floor", [...ids, "one-too-many"], levels)).toMatchObject({ status: "not_checked", reason: expect.stringContaining("64") });
});

describe("programme budget", () => {
  const m2 = (value: number) => units.of("area", value, "m2");
  async function budgetRun(roomIds: string[], budget: unknown) {
    const script = defineScript({
      kind: "layout",
      reads: { ids: ["floor", ...roomIds], levels: true },
      parameters: {},
      run(ctx) {
        ctx.report("Budget", building.floorRoomCoverage(ctx, "floor", roomIds, budget as FloorAreaBudgetInput));
      },
    });
    return execute(model, script);
  }
  async function budgetOf(roomIds: string[], budget: FloorAreaBudgetInput) {
    const output = await budgetRun(roomIds, budget);
    if (output.kind !== "edits") throw new Error(JSON.stringify(output));
    const result = output.report?.[0]?.value as FloorRoomCoverage;
    if (result.status !== "checked") throw new Error(result.reason);
    return result.budget;
  }

  it("sets the floor against targets and a reserve, with modelled areas from the saved outlines", async () => {
    const budget = await budgetOf(["room-a", "room-b"], { targets: [{ roomId: "room-a", area: m2(10) }, { roomId: "room-b", area: m2(6) }], reserve: m2(2) });
    expect(budget).toMatchObject({
      status: "within", floorArea: { value: 20 }, targetArea: { value: 16 }, reserve: { value: 2 }, unprogrammedArea: { value: 2 },
      modelledRoomArea: { value: 16 }, unclaimedArea: { value: 4 }, roomsWithoutTarget: [], targetsWithoutRoom: [], reasons: [],
      rooms: [
        { roomId: "room-a", target: { value: 10 }, modelled: { value: 12 }, difference: { value: 2 } },
        { roomId: "room-b", target: { value: 6 }, modelled: { value: 8 }, difference: { value: 2 } },
      ],
    });
  });

  it("calls a programme that needs more than the floor over-allocated, even with a room still untargeted", async () => {
    const budget = await budgetOf(["room-a", "room-b", "space-c"], { targets: [{ roomId: "room-a", area: units.of("area", 161.459, "ft2") }, { roomId: "room-b", area: m2(6) }] });
    expect(budget).toMatchObject({ status: "over_allocated", roomsWithoutTarget: ["space-c"], reasons: [expect.stringContaining("more area than the floor")] });
    expect(budget?.unprogrammedArea.value).toBeCloseTo(-1, 3);
  });

  it("calls a programme underdetermined when a checked room has no target or a target has no checked room", async () => {
    const budget = await budgetOf(["room-a", "room-b", "on-other-level"], { targets: [{ roomId: "room-a", area: m2(10) }, { roomId: "on-other-level", area: m2(5) }] });
    expect(budget).toMatchObject({
      status: "underdetermined", roomsWithoutTarget: ["room-b"], targetsWithoutRoom: ["on-other-level"],
      rooms: [{ roomId: "on-other-level", target: { value: 5 } }, { roomId: "room-a" }, { roomId: "room-b", modelled: { value: 8 } }],
    });
    expect(budget?.rooms[0]).not.toHaveProperty("modelled");
    expect(budget?.reasons).toHaveLength(2);
  });

  it("refuses a budget that is not areas, and gives no budget when none is asked for", async () => {
    await expect(budgetRun(["room-a"], { targets: [{ roomId: "room-a", area: units.mm(10) }] })).rejects.toThrow("must be an area");
    await expect(budgetRun(["room-a"], { targets: [{ roomId: "room-a", area: m2(1) }, { roomId: "room-a", area: m2(2) }] })).rejects.toThrow("has two targets");
    expect(await run(model, "floor", ["room-a"])).not.toHaveProperty("budget");
  });
});
