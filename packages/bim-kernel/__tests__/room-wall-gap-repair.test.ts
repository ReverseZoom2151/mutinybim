/** @jest-environment node */
import { asElementId, asRevision, executeCommand, previewRoomFromWalls, previewWallGapRepair, withUpgradePolicy, type Command, type ModelState, type Vec2 } from "../src";
import { withPackSet } from "../src/packs";
import { BUILTINS, L1, L2, box, modelWith, wall } from "./a13b-fixtures";

const run = <T>(fn: () => T): T => withPackSet(BUILTINS, () => withUpgradePolicy(() => true, fn));
const inside = { x: 3500, y: 2100 };
const opened = () => box("w", 0, 0, 6000, 4000).map((w) => w.id === "w-e" ? wall("w-e", { x: 6000, y: 0 }, { x: 6000, y: 3750 }) : w);

describe("wall-gap extension preview", () => {
  it("proves a single straight extension against the existing command and does not apply or place a room", () => run(() => {
    const model = modelWith(opened());
    const before = model.elements;
    expect(previewRoomFromWalls(before, L1, inside).ok).toBe(false);
    const found = previewWallGapRepair(model, L1, inside);
    if (!found.ok) throw new Error(found.message);
    expect(found.from).toMatchObject({ wallId: "w-e", end: "end", at: { x: 6000, y: 3750 } });
    expect(found.target).toMatchObject({ wallId: "w-n", end: "start", at: { x: 6000, y: 4000 } });
    expect(found.gap).toEqual({ kind: "length", value: 0.25 });
    expect(found.changedIds).toEqual(["w-e"]);
    expect(found.outline).toHaveLength(4);
    expect(model.elements).toBe(before);
    expect(model.elements["w-e"]).toMatchObject({ end: { x: 6000, y: 3750 } });
    const applied = executeCommand(model, found.command);
    if (!applied.ok) throw new Error(applied.error.message);
    expect(previewRoomFromWalls(applied.model.elements, L1, inside)).toMatchObject({ ok: true, outline: found.outline });
    expect(Object.values(applied.model.elements).some((el) => el.kind === "space")).toBe(false);
  }));

  const collinear = () => modelWith([
    ...box("w", 0, 0, 6000, 4000).filter((w) => w.id !== "w-n"),
    wall("nw", { x: 0, y: 4000 }, { x: 2875, y: 4000 }),
    wall("ne", { x: 3125, y: 4000 }, { x: 6000, y: 4000 }),
  ]);

  function choicesOf(model: ModelState, seed = inside) {
    const advice = previewWallGapRepair(model, L1, seed);
    if (advice.ok || !advice.choices) throw new Error(advice.ok ? "A wall was picked automatically" : advice.message);
    return advice.choices;
  }

  function areaOf(outline: readonly Vec2[]): number {
    return Math.abs(outline.reduce((sum, p, i) => {
      const q = outline[(i + 1) % outline.length]!;
      return sum + p.x * q.y - q.x * p.y;
    }, 0)) / 2e6;
  }

  it.each([false, true])("offers two live-checked choices that close the same room with rotated plan %s", (rotated) => run(() => {
    const base = collinear();
    const transform = (p: Vec2) => rotated ? { x: (4 * p.x - 3 * p.y) / 5, y: (3 * p.x + 4 * p.y) / 5 } : p;
    const model = rotated ? { ...base, elements: Object.fromEntries(Object.entries(base.elements).map(([id, e]) =>
      [id, e.kind === "wall" ? { ...e, start: transform(e.start), end: transform(e.end) } : e])) } : base;
    const seed = transform(inside);
    expect(previewRoomFromWalls(model.elements, L1, seed).ok).toBe(false);
    const before = JSON.stringify(model);
    const offered = choicesOf(model, seed);
    expect(offered.map((p) => p.from.wallId)).toEqual(["ne", "nw"]);
    const areas = [];
    for (const available of offered) {
      const reviewed = previewWallGapRepair(model, L1, seed, available.direction);
      if (!reviewed.ok) throw new Error(reviewed.message);
      expect(reviewed.changedIds).toEqual([available.from.wallId]);
      expect(reviewed.command.to).toEqual(available.target.at);
      const next = executeCommand(model, reviewed.command);
      if (!next.ok) throw new Error(next.error.message);
      const room = previewRoomFromWalls(next.model.elements, L1, seed);
      if (!room.ok) throw new Error(room.message);
      expect(new Set(room.boundary.map((e) => e.elementId))).toEqual(new Set(["w-e", "w-w", "w-s", "ne", "nw"]));
      expect(areaOf(room.outline)).toBeCloseTo((6000 - 200) * (4000 - 200) / 1e6, 6);
      expect(room.areaM2).toBeCloseTo(areaOf(room.outline), 8);
      expect(next.model.elements[available.target.wallId]).toEqual(model.elements[available.target.wallId]);
      areas.push(room.areaM2);
    }
    expect(areas[0]).toBeCloseTo(areas[1]!, 8);
    expect(JSON.stringify(model)).toBe(before);
  }));

  it("refuses a stale or fabricated direction and any non-equivalent alternative", () => run(() => {
    const model = collinear();
    const choice = choicesOf(model)[0]!.direction;
    expect(previewWallGapRepair({ ...model, revision: asRevision(99) }, L1, inside, choice)).toMatchObject({ ok: false, message: expect.stringMatching(/model changed/) });
    expect(previewWallGapRepair(model, L1, inside, { ...choice, targetWallId: "w-w" })).toMatchObject({ ok: false, message: expect.stringMatching(/no longer matches/) });
    const east = model.elements.ne;
    if (east?.kind !== "wall") throw new Error("Missing east wall");
    const unequal = { ...model, elements: { ...model.elements, ne: { ...east, thickness: 350 } } };
    expect(previewWallGapRepair(unequal, L1, inside)).toEqual({ ok: false, message: expect.stringMatching(/same isolated room/) });
  }));

  it("keeps a door fixed on the moved start and refuses alternatives that would orphan it", () => run(() => {
    const source = collinear();
    const placed = executeCommand(source, { type: "create_hosted", elementId: "door", kind: "opening", openingType: "door",
      hostId: "ne", s: 1200, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    if (!placed.ok) throw new Error(placed.error.message);
    const model = placed.model;
    const choice = choicesOf(model).find((p) => p.from.wallId === "ne")!.direction;
    const repair = previewWallGapRepair(model, L1, inside, choice);
    if (!repair.ok) throw new Error(repair.message);
    const valid = executeCommand(model, repair.command);
    if (!valid.ok) throw new Error(valid.error.message);
    const door = model.elements.door;
    if (door?.kind !== "opening") throw new Error("Missing hosted door");
    expect(valid.model.elements.door).toMatchObject({ hostId: "ne", position: door.position, offset: 1450 });
    const broken = { ...model, elements: { ...model.elements, door: { ...door, position: { x: 9000, y: 4000 } } } };
    expect(previewWallGapRepair(broken, L1, inside)).toEqual({ ok: false, message: expect.stringMatching(/same isolated room/) });
  }));

  it("recloses only the intended existing room without changing another room", () => run(() => {
    const source = collinear();
    let model = { ...source, elements: { ...source.elements,
      ...Object.fromEntries(box("other", 9000, 0, 15_000, 4000).map((w) => [w.id, w])) } };
    const apply = (command: Command) => {
      const result = executeCommand(model, command);
      if (!result.ok) throw new Error(result.error.message);
      model = result.model;
    };
    apply({ type: "move_line_end", elementId: "ne", end: "start", to: { x: 2875, y: 4000 } });
    apply({ type: "place_space_in_walls", spaceId: "first", levelId: L1, seed: inside });
    apply({ type: "place_space_in_walls", spaceId: "second", levelId: L1, seed: { x: 12_500, y: 2100 } });
    const unrelated = model.elements.second;
    apply({ type: "move_line_end", elementId: "ne", end: "start", to: { x: 3125, y: 4000 }, disjoin: true });
    expect(model.elements.first).toMatchObject({ bounds: { open: expect.anything() } });
    const options = choicesOf(model);
    for (const option of options) {
      const chosen = previewWallGapRepair(model, L1, inside, option.direction);
      if (!chosen.ok) throw new Error(chosen.message);
      expect(chosen.changedIds).toEqual(["first", option.from.wallId]);
      const result = executeCommand(model, chosen.command);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.model.elements.second).toEqual(unrelated);
      const room = result.model.elements.first;
      if (room?.kind !== "space" || room.bounds.kind !== "bounded") throw new Error("Missing first room");
      expect(room.bounds.open).toBeUndefined();
      expect(areaOf(room.bounds.outline)).toBeCloseTo(22.04, 6);
    }
  }));

  it("refuses competing nearby targets instead of offering a multi-wall repair", () => run(() => {
    const model = collinear();
    const competing = wall("third", { x: 3000, y: 4300 }, { x: 3000, y: 4000 });
    const candidate = { ...model, elements: { ...model.elements, [competing.id]: competing } };
    const result = previewWallGapRepair(candidate, L1, inside);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.choices).toBeUndefined();
  }));

  it("refuses if fixing the local gap would still leave the picked region open", () => run(() => {
    const model = modelWith(opened().filter((w) => w.id !== "w-w"));
    expect(previewWallGapRepair(model, L1, inside).ok).toBe(false);
  }));

  it("does not offer an extension for a closed room or a different level", () => run(() => {
    expect(previewWallGapRepair(modelWith(box("w", 0, 0, 6000, 4000)), L1, inside)).toMatchObject({ ok: false, message: expect.stringMatching(/already close/) });
    expect(previewWallGapRepair(modelWith(opened()), L2, inside)).toMatchObject({ ok: false });
  }));

  it("lists hosted openings and a bounded space affected by the repair", () => run(() => {
    let m = modelWith(box("w", 0, 0, 6000, 4000));
    const apply = (command: Command) => {
      const step = executeCommand(m, command);
      if (!step.ok) throw new Error(step.error.message);
      m = step.model;
    };
    apply({ type: "place_space_in_walls", spaceId: "office", levelId: L1, seed: inside });
    apply({ type: "create_hosted", elementId: "door", kind: "opening", openingType: "door", hostId: "w-e", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 } });
    apply({ type: "move_line_end", elementId: "w-e", end: "end", to: { x: 6000, y: 3750 }, disjoin: true });
    expect(m.elements.office).toMatchObject({ bounds: { open: expect.anything() } });
    const found = previewWallGapRepair(m, L1, inside);
    if (!found.ok) throw new Error(found.message);
    expect(found.changedIds).toContain(asElementId("office"));
    expect(found.reviewIds).toContain(asElementId("door"));
  }));
});
