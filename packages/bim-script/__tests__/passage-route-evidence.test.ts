import { DEFAULT_SETTINGS, asRevision, commandSchema, executeCommand, withUpgradePolicy, type Command, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, units, type PassageRouteEvidence, type PassageRouteSpec } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";

const features = serverProtocol().features;
const toPlan = (p: Vec2) => ({ x: units.mm(p.x), y: units.mm(p.y) });
const at = (x: number, y: number) => ({ x, y });
const identity = (p: Vec2): Vec2 => p;

function apply(m: ModelState, cmd: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(cmd)));
  if (!r.ok) throw new Error(r.error.message);
  return { ...r.model, revision: asRevision(Number(m.revision) + 1) };
}

function fixture(rotate = identity, notch = false) {
  let m: ModelState = { modelId: "saved-passage", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = apply(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const outer = [at(0, 0), at(6000, 0), at(6000, 1400),
    ...(notch ? [at(2000, 1400), at(2000, 500), at(1500, 500), at(1500, 1400)] : []), at(0, 1400)];
  m = apply(m, { type: "create_elements", kind: "wall", idPrefix: "outline", levelId: "L1", closed: true,
    points: outer.map(rotate), size: { thicknessMm: 200, heightMm: 2800 } });
  m = apply(m, { type: "create_element", kind: "wall", elementId: "divider", levelId: "L1",
    placement: { kind: "line", start: rotate(at(3000, 0)), end: rotate(at(3000, 1400)) }, size: { thicknessMm: 200, heightMm: 2800 } });
  for (const [i, id, x] of [[1, "west", 1000], [2, "east", 5000]] as const) {
    m = apply(m, { type: "place_space_in_walls", levelId: "L1", spaceId: id, number: `${i}`, name: "Hall", seed: rotate(at(x, 700)) });
  }
  m = door(m, "passage", 850);
  const spec = { levelId: "L1", roomIds: ["west", "east"], doorIds: ["passage"], start: toPlan(rotate(at(1000, 700))), end: toPlan(rotate(at(5000, 700))) };
  return { m, spec };
}

function door(m: ModelState, id: string, widthMm: number, hostId = "divider", sill?: number) {
  return apply(m, { type: "create_hosted", kind: "opening", elementId: id, hostId, openingType: "door", s: 700, side: 1,
    size: { widthMm, heightMm: 2100 }, ...(sill !== undefined ? { values: { "opening.sill_mm": sill } } : {}) });
}

function column(m: ModelState, pos: Vec2) {
  return apply(m, { type: "create_element", kind: "column", elementId: "blocking-column", levelId: "L1",
    placement: { kind: "point", position: pos }, size: { widthMm: 240, depthMm: 240, heightMm: 2600 } });
}

async function run(m: ModelState, spec: PassageRouteSpec, options?: { readonly partial?: boolean; readonly edited?: boolean }) {
  const script = defineScript({ kind: "layout", reads: { levels: true,
    kinds: options?.partial ? ["wall", "opening", "space"] : ["wall", "space", "opening", "element_type", "column", "part", "part_type", "organization"] },
    parameters: {}, run(ctx) {
      if (options?.edited) building.editSpace(ctx, "west", { name: "Not saved" });
      ctx.report("Passage", building.passageRouteEvidence(ctx, spec));
    } });
  const result = await runScript(script, { slice: sliceModel(m, script.manifest.reads, [], features), values: {}, scriptHash: "passage-route-test" });
  if (result.kind !== "edits" || !result.report?.length) throw new Error("Expected a passage report.");
  return { result, evidence: result.report[0]!.value as unknown as PassageRouteEvidence };
}

it("uses ordered wall-bounded room legs and the shared native cut without mutating the model", async () => {
  const { m, spec } = fixture();
  const before = JSON.stringify(m);
  const { result, evidence } = await run(m, spec);
  expect(result.steps).toBe(0);
  expect(evidence).toMatchObject({ status: "measured", snapshot: { modelId: m.modelId, revision: m.revision },
    limitingSampledWidth: { kind: "length", value: 0.85 }, limitingIndexes: [1], sections: [
      { kind: "room_sample", roomId: "west", at: { x: { value: 1.95 }, y: { value: expect.closeTo(0.7, 12) } }, width: { value: 1.2 } },
      { kind: "modeled_door_cut", doorId: "passage", hostId: "divider", width: { value: 0.85 } },
      { kind: "room_sample", roomId: "east", at: { x: { value: 4.05 }, y: { value: expect.closeTo(0.7, 12) } }, width: { value: 1.2 } },
    ] });
  expect(JSON.stringify(m)).toBe(before);
  const reversed = await run(m, { ...spec, roomIds: ["east", "west"], start: spec.end, end: spec.start });
  expect(reversed.evidence).toMatchObject({ status: "measured", limitingSampledWidth: { value: 0.85 }, limitingIndexes: [1] });
});

it("measures actual room cross-sections on a rotated plan and responds to a wider saved cut", async () => {
  const rotation = (p: Vec2): Vec2 => ({ x: (p.x - p.y) / Math.SQRT2, y: (p.x + p.y) / Math.SQRT2 });
  const { m, spec } = fixture(rotation);
  const result = await run(m, spec);
  expect(result.evidence.status).toBe("measured");
  if (result.evidence.status !== "measured") throw new Error(result.evidence.message);
  expect(result.evidence.sections.map((s) => s.kind)).toEqual(["room_sample", "modeled_door_cut", "room_sample"]);
  expect(result.evidence.sections[0]?.width.value).toBeCloseTo(1.2, 5);
  expect(result.evidence.sections[2]?.width.value).toBeCloseTo(1.2, 5);
  const replaced = door(apply(m, { type: "delete_elements", ids: ["passage"], policy: "refuse" }), "wider", 1100);
  const widened = await run(replaced, { ...spec, doorIds: ["wider"] });
  expect(widened.evidence).toMatchObject({ status: "measured", snapshot: { revision: replaced.revision }, limitingSampledWidth: { value: 1.1 }, limitingIndexes: [1] });
});

it("withholds the number for a modeled floor obstruction but leaves an unrelated column alone", async () => {
  const { m, spec } = fixture();
  const blocking = column(m, at(1750, 700));
  const reviewed = await run(blocking, spec);
  expect(reviewed.evidence).toMatchObject({ status: "not_checked", sourceId: "blocking-column", message: expect.stringMatching(/obstruction/) });
  expect(reviewed.evidence).not.toHaveProperty("limitingSampledWidth");
  expect(reviewed.result.steps).toBe(0);
  const other = await run(column(m, at(1800, 2200)), spec);
  expect(other.evidence).toMatchObject({ status: "measured", limitingSampledWidth: { value: 0.85 } });
});

it("rejects an exterior door, a raised opening, partial or stale sources and wrong authored endpoints", async () => {
  const { m, spec } = fixture();
  const exterior = door(m, "exterior", 850, "outline-1");
  expect((await run(exterior, { ...spec, doorIds: ["exterior"] })).evidence).toMatchObject({ status: "not_checked", message: expect.stringMatching(/opposite faces/) });
  const raised = door(apply(m, { type: "delete_elements", ids: ["passage"], policy: "refuse" }), "raised", 850, "divider", 100);
  expect((await run(raised, { ...spec, doorIds: ["raised"] })).evidence).toMatchObject({ status: "not_checked", message: expect.stringMatching(/floor plane/) });
  expect((await run(column(m, at(1750, 700)), spec, { partial: true })).evidence).toMatchObject({ status: "not_checked", message: expect.stringMatching(/complete/) });
  expect((await run(m, { ...spec, expected: { modelId: m.modelId, revision: 1 } })).evidence).toMatchObject({ status: "not_checked", message: expect.stringMatching(/changed/) });
  expect((await run(m, { ...spec, end: spec.start })).evidence).toMatchObject({ status: "not_checked", message: expect.stringMatching(/strictly inside/) });
  expect((await run(m, spec, { edited: true })).evidence).toMatchObject({ status: "not_checked", message: expect.stringMatching(/staging/) });
});


it("does not route around a native concave wall notch or measure a different room leg", async () => {
  const { m, spec } = fixture(identity, true);
  const result = await run(m, spec);
  expect(result.evidence).toMatchObject({ status: "not_checked", sourceId: "west", message: expect.stringMatching(/straight leg leaves/) });
  expect(result.evidence).not.toHaveProperty("limitingSampledWidth");
  expect(result.result.steps).toBe(0);
});


it("checks independent authored turns and reports the known room and door bottlenecks separately", async () => {
  const offset = fixture(identity, true);
  const via = [{ roomId: "west", points: [at(1200, 300), at(2300, 300), at(2600, 680)].map(toPlan) }];
  const moved = await run(offset.m, { ...offset.spec, via });
  expect(moved.result.steps).toBe(0);
  expect(moved.evidence).toMatchObject({
    status: "measured", limitingSampledWidth: { value: expect.closeTo(0.3, 10) }, limitingIndexes: [1],
  });
  if (moved.evidence.status !== "measured") throw new Error(moved.evidence.message);
  expect(moved.evidence.path.slice(1, 4)).toEqual(via[0]?.points);
  expect(moved.evidence.sections[1]).toMatchObject({
    kind: "room_sample", from: { y: { value: expect.closeTo(0.1, 10) } }, to: { y: { value: expect.closeTo(0.4, 10) } },
  });

  const wide = fixture();
  const second = await run(wide.m, { ...wide.spec, via: [{ roomId: "east", points: [toPlan(at(4200, 1050))] }] });
  expect(second.evidence).toMatchObject({
    status: "measured", limitingSampledWidth: { value: 0.85 }, limitingIndexes: [1],
  });
});

it("refuses a crossed notch, off-room waypoint, duplicated point, missing door and obstructed turn", async () => {
  const { m, spec } = fixture(identity, true);
  const inWest = (points: Vec2[]): PassageRouteSpec => ({ ...spec, via: [{ roomId: "west", points: points.map(toPlan) }] });
  const route = inWest([at(1200, 300), at(2300, 300), at(2600, 680)]);
  const cases: readonly [ModelState, PassageRouteSpec, RegExp][] = [
    [m, inWest([at(2300, 700)]), /straight leg leaves/],
    [m, inWest([at(5100, 800)]), /strictly inside/],
    [m, inWest([at(1000, 700)]), /has no length/],
    [m, { ...route, doorIds: ["unread-door"] }, /exact native door/],
    [column(m, at(1750, 300)), route, /obstruction/],
  ];
  for (const [saved, input, reason] of cases) {
    const { evidence, result } = await run(saved, input);
    expect(evidence).toMatchObject({ status: "not_checked", message: expect.stringMatching(reason) });
    expect(evidence).not.toHaveProperty("limitingSampledWidth");
    expect(result.steps).toBe(0);
  }
});
