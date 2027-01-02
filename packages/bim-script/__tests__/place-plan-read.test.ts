/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * building.placePlanRead (#5286 slice 2): a plan read placed as walls with hosted doors and windows, as ordinary
 * script edits, with a skipped list and a reason for each item left out. The reads are built by hand, so each case
 * is exact; the last test places the Showcase A-1260 read and checks it gives the seed's walls.
 */
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, units, type PlacePlanReadSpec, type PlanReadToPlace, type PlanSetLevelToPlace } from "../src";
import { showcasePlanRead, showcasePlanReadSetup } from "../../bim-first-party/src/seed/showcase-plan-read";

const PIN = `sha256:${"5".repeat(64)}`;

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function base(): ModelState {
  const empty: ModelState = { modelId: "place-plan-read-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3600 },
  ].reduce((m, c) => apply(m, c as Command), empty);
}

async function place(read: PlanReadToPlace | PlanSetLevelToPlace, spec: PlacePlanReadSpec) {
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds: ["wall", "opening"] },
    parameters: {},
    run(ctx) {
      ctx.report("placed", building.placePlanRead(ctx, read, spec));
    },
  });
  const initial = base();
  const out = await runScript(script, { slice: sliceModel(initial, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
  const result = out.report?.[0]?.value as ReturnType<typeof building.placePlanRead>;
  const commands = out.batches.flatMap((b) => b.commands as readonly Command[]);
  return { result, model: out.batches.reduce(apply, initial), commands };
}

const wall = (id: string, x1: number, y1: number, x2: number, y2: number, confidence = "paired", thicknessMm = 200) =>
  ({ id, start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thicknessMm, confidence });

/** A 6 x 4 m room: four paired walls, an extra one-line wall, a zero-length wall and a wall of a kind no read gives. */
const ROOM: PlanReadToPlace = {
  walls: [
    wall("W1", 0, 0, 6000, 0), wall("W2", 6000, 0, 6000, 4000), wall("W3", 6000, 4000, 0, 4000), wall("W4", 0, 4000, 0, 0),
    wall("W5", 3000, 0, 3000, 4000, "single_face", 100),
    wall("W6", 1000, 1000, 1000, 1000),
    wall("W7", 0, 2000, 6000, 2000, "hatched"),
  ],
  doors: [
    { id: "D1", wallIndex: 0, alongMm: 1450, widthMm: 900, hingeSide: "left", swingSide: 1 },
    { id: "D2", wallIndex: 0, alongMm: 1800, widthMm: 900, hingeSide: "right", swingSide: -1 },
    { id: "D3", wallIndex: null, alongMm: null, widthMm: 900, hingeSide: null, swingSide: null },
    { id: "D4", wallIndex: 4, alongMm: 2000, widthMm: 800, hingeSide: "left", swingSide: 1 },
  ],
  windows: [
    { id: "WIN1", wallIndex: 2, alongMm: 3000, widthMm: 1600 },
    { id: "WIN2", wallIndex: 1, alongMm: 3800, widthMm: 1200 },
    { id: "WIN3", wallIndex: 6, alongMm: 3000, widthMm: 1200 },
  ],
};

describe("building.placePlanRead", () => {
  it("places accepted walls and hosts doors and windows at the read's station, and says why the rest were skipped", async () => {
    const { result, model, commands } = await place(ROOM, { level: "Level 1", height: units.mm(3000) });
    expect(result.level).toBe("L1");
    expect(result.walls.map((w) => [w.readId, w.confidence])).toEqual([["W1", "paired"], ["W2", "paired"], ["W3", "paired"], ["W4", "paired"]]);
    expect(result.doors.map((d) => d.readId)).toEqual(["D1"]);
    expect(result.windows.map((w) => w.readId)).toEqual(["WIN1"]);
    expect(result.skipped).toEqual([
      { readId: "W5", kind: "wall", reason: "single_face is not accepted: add it to accept to place it" },
      { readId: "W6", kind: "wall", reason: "zero length: both ends are the same point" },
      { readId: "W7", kind: "wall", reason: 'unknown kind "hatched": check it, and place it with building.wall if it is a wall' },
      { readId: "D2", kind: "door", reason: "overlaps D1 on wall W1" },
      { readId: "D3", kind: "door", reason: "on no wall in the read" },
      { readId: "D4", kind: "door", reason: "its wall W5 was not placed (single_face is not accepted)" },
      { readId: "WIN2", kind: "window", reason: "runs past the end of wall W2" },
      { readId: "WIN3", kind: "window", reason: 'its wall W7 was not placed (unknown kind "hatched")' },
    ]);

    expect(new Set(commands.flatMap((c) => (c.type === "create_elements" ? [c.levelId] : [])))).toEqual(new Set(["L1"]));
    const w1 = model.elements[result.walls[0]!.id];
    expect(w1?.kind).toBe("wall");
    if (w1?.kind === "wall") {
      expect(w1.thickness).toBe(200);
      expect(w1.height).toBe(3000);
    }
    const d1 = model.elements[result.doors[0]!.id];
    expect(d1?.kind).toBe("opening");
    if (d1?.kind === "opening") {
      expect(d1.hostId).toBe(result.walls[0]!.id);
      expect(d1.hostId).toBe(result.doors[0]!.wall);
      expect(d1.offset).toBeCloseTo(1450, 3);
      expect(d1.width).toBeCloseTo(900, 3);
      expect(d1.values?.["architecture.door_operation"]).toBe("SINGLE_SWING_LEFT");
    }
    const win1 = model.elements[result.windows[0]!.id];
    expect(win1?.kind).toBe("opening");
    if (win1?.kind === "opening") {
      expect(win1.openingType).toBe("window");
      expect(win1.hostId).toBe(result.walls[2]!.id);
      expect(win1.offset).toBeCloseTo(3000, 3);
      expect(win1.width).toBeCloseTo(1600, 3);
    }
  });

  it("places a one-line wall and the door on it when accept asks for it", async () => {
    const { result, model } = await place(ROOM, { level: "L1", accept: ["paired", "single_face"] });
    expect(result.walls.map((w) => w.readId)).toEqual(["W1", "W2", "W3", "W4", "W5"]);
    expect(result.doors.map((d) => d.readId)).toEqual(["D1", "D4"]);
    const w5 = model.elements[result.walls[4]!.id];
    expect(w5?.kind === "wall" ? w5.thickness : null).toBe(100);
    expect(result.skipped.map((s) => s.readId)).toEqual(["W6", "W7", "D2", "D3", "WIN2", "WIN3"]);
  });

  it("takes one level of a plan set and places on that level, with the given wall type and opening sizes", async () => {
    const level: PlanSetLevelToPlace = { levelId: "L2", plan: { walls: [wall("W1", 0, 0, 5000, 0)], windows: [{ id: "WIN1", wallIndex: 0, alongMm: 2500, widthMm: 1000 }] } };
    const { result, model, commands } = await place(level, { windowHeight: units.mm(1200), windowSill: units.mm(900), height: units.mm(3000) });
    expect(result.level).toBe("L2");
    expect(commands.flatMap((c) => (c.type === "create_elements" ? [c.levelId] : []))).toEqual(["L2"]);
    const win = model.elements[result.windows[0]!.id];
    expect(win?.kind === "opening" ? [win.width, win.height] : null).toEqual([1000, 1200]);
    expect(result.skipped).toEqual([]);
  });

  it("gives the same ids on every run", async () => {
    const a = await place(ROOM, { level: "L1" });
    const b = await place(ROOM, { level: "L1" });
    expect(b.result).toEqual(a.result);
    expect(b.commands).toEqual(a.commands);
  });

  it("refuses a read it can't use, an unknown wall kind in accept, a misspelled option and a read with no level, in words", async () => {
    await expect(place({ walls: [{ ...wall("W1", 0, 0, 1000, 0), start: { x: "0" as unknown as number, y: 0 } }] }, { level: "L1" }))
      .rejects.toThrow(/walls\.0\.start\.x/);
    await expect(place(ROOM, { level: "L1", accept: ["paired", "pared"] } as unknown as PlacePlanReadSpec)).rejects.toThrow(/"pared", which is no wall kind/);
    await expect(place(ROOM, { level: "L1", hieght: units.mm(3000) } as PlacePlanReadSpec)).rejects.toThrow(/hieght.*height/);
    await expect(place(ROOM, {})).rejects.toThrow(/names no level/);
  });

  it("places the Showcase A-1260 read as the same walls the seed places, and skips the one-line wall", async () => {
    const read = showcasePlanRead();
    const { result, commands } = await place(read, { level: "L1", height: units.ft(9) });
    const seedWalls = showcasePlanReadSetup().flatMap((c) => (c.type === "create_element" && c.kind === "wall" ? [c] : []));
    const kitWalls = commands.flatMap((c) => (c.type === "create_elements" && c.kind === "wall" ? [c] : []));
    expect(kitWalls).toHaveLength(seedWalls.length);
    kitWalls.forEach((k, n) => {
      const s = seedWalls[n]!;
      if (s.placement?.kind !== "line") throw new Error("seed wall is not a line");
      expect(k.points[0]!.x).toBeCloseTo(s.placement.start.x, 2);
      expect(k.points[0]!.y).toBeCloseTo(s.placement.start.y, 2);
      expect(k.points[1]!.x).toBeCloseTo(s.placement.end.x, 2);
      expect(k.points[1]!.y).toBeCloseTo(s.placement.end.y, 2);
      expect(k.size?.thicknessMm).toBeCloseTo(s.size?.thicknessMm ?? 0, 2);
      expect(k.size?.heightMm).toBeCloseTo(s.size?.heightMm ?? 0, 0);
    });
    const onSeed = new Set(seedWalls.map((c) => c.elementId));
    expect(result.walls.every((w) => onSeed.has(`a1260-wall-${w.readId.toLowerCase()}`))).toBe(true);
    const oneLine = read.walls.filter((w) => w.confidence === "single_face").map((w) => w.id);
    expect(oneLine.length).toBeGreaterThan(0);
    expect(result.skipped).toEqual(oneLine.map((readId) => ({ readId, kind: "wall", reason: "single_face is not accepted: add it to accept to place it" })));
  });
});
