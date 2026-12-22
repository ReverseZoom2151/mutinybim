/**
 * @jest-environment node
 *
 * `building.ratings`: fire, smoke and sound ratings read the same way (the
 * element, then its type), and a door type swap reports what it loses.
 * Idea #213 (one barrier registry): a wall and a door with fire and sound
 * ratings; a fire-only door swap keeps the fire rating and reports the STC
 * it drops.
 *
 * Fails before the change: `building.ratings` didn't exist, and sound was not
 * a rating kind (only a free-text parameter), so no swap could report it.
 */
import { DEFAULT_SETTINGS, ELEMENT_TYPES_FEATURE, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, defineScript, runScript, sliceModel, units } from "../src";

beforeAll(() => installFirstPartyAddOns());

const empty: ModelState = { modelId: "ratings-script", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const FEATURES = [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE, ELEMENT_TYPES_FEATURE];

async function run(body: Parameters<typeof defineScript>[0]["run"]) {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: ["wall", "opening", "element_type"] }, parameters: {}, run: body });
  const out = await runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:building-ratings" });
  if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}: ${JSON.stringify(out)}`);
  return Object.fromEntries((out.report ?? []).map((r) => [r.label, r.value])) as Record<string, unknown>;
}

describe("building.ratings", () => {
  it("reads fire and sound on a wall and a door, and a fire-only door swap reports the STC it loses", async () => {
    const reports = await run((ctx) => {
      building.level(ctx, { name: "Level 1", elevation: units.ft(0), id: "L1" });
      ctx.edit({ type: "create_element_type", typeId: "wt-1h-stc50", name: "1 h partition STC 50", forKinds: ["wall"], values: { "arch.fire_resistance": 1, "architecture.acoustic_rating": "STC 50" } });
      ctx.edit({ type: "create_element_type", typeId: "dt-45-stc46", name: "HM door 45 min STC 46", forKinds: ["opening"], values: { "arch.fire_rating": "45 min", "architecture.acoustic_rating": "STC 46" } });
      ctx.edit({ type: "create_element_type", typeId: "dt-45", name: "HM door 45 min", forKinds: ["opening"], values: { "arch.fire_rating": "45 min" } });
      ctx.edit({ type: "create_element_type", typeId: "dt-20-stc40", name: "Wood door 20 min STC 40", forKinds: ["opening"], values: { "arch.fire_rating": "20 min", "architecture.acoustic_rating": "STC 40" } });
      const wall = building.wall(ctx, { id: "w1", level: "L1", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(20), y: units.ft(0) }, typeId: "wt-1h-stc50" });
      const door = building.door(ctx, { id: "d1", wall, along: units.ft(6), width: units.in(36), height: units.in(84), typeId: "dt-45-stc46" });
      ctx.report("wall", building.ratings(ctx, wall));
      ctx.report("door", building.ratings(ctx, door));
      ctx.report("fireOnlySwap", building.ratings(ctx, door, { typeId: "dt-45" }));
      ctx.report("lowerSwap", building.ratings(ctx, door, { typeId: "dt-20-stc40" }));
      ctx.report("sameSwap", building.ratings(ctx, door, { typeId: "dt-45-stc46" }));
    });
    const texts = (r: unknown) => Object.fromEntries((r as { ratings: { kind: string; text: string | null }[] }).ratings.map((x) => [x.kind, x.text]));
    expect(texts(reports.wall)).toMatchObject({ fire_resistance: "1-hour", acoustic: "STC 50" });
    expect(texts(reports.door)).toMatchObject({ fire_resistance: "45-minute", acoustic: "STC 46" });

    const swap = reports.fireOnlySwap as { ratings: { kind: string; after: number | null; lost: boolean; lowered: boolean }[]; losses: string[] };
    expect(swap.ratings.find((r) => r.kind === "fire_resistance")).toMatchObject({ after: 0.75, lost: false, lowered: false });
    expect(swap.ratings.find((r) => r.kind === "acoustic")).toMatchObject({ after: null, lost: true });
    expect(swap.losses).toEqual(['Sound transmission class: STC 46 now, none with "HM door 45 min".']);

    expect((reports.lowerSwap as { losses: string[] }).losses).toEqual([
      'Fire resistance: 45-minute now, 20-minute with "Wood door 20 min STC 40".',
      'Sound transmission class: STC 46 now, STC 40 with "Wood door 20 min STC 40".',
    ]);
    expect((reports.sameSwap as { losses: string[] }).losses).toEqual([]);
  });

  it("an instance's own rating outlives the swap, and an unknown type or option is refused in words", async () => {
    const reports = await run((ctx) => {
      building.level(ctx, { name: "Level 1", elevation: units.ft(0), id: "L1" });
      ctx.edit({ type: "create_element_type", typeId: "dt-45", name: "HM door 45 min", forKinds: ["opening"], values: { "arch.fire_rating": "45 min" } });
      const wall = building.wall(ctx, { id: "w1", level: "L1", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(20), y: units.ft(0) } });
      const door = building.door(ctx, { id: "d1", wall, along: units.ft(6), width: units.in(36), height: units.in(84), typeId: "dt-45", values: { "architecture.acoustic_rating": "STC 35" } });
      ctx.report("noType", building.ratings(ctx, door, { typeId: null }).losses);
      let missing = "";
      try { building.ratings(ctx, door, { typeId: "nope" }); } catch (e) { missing = (e as Error).message; }
      ctx.report("missing", missing);
      let typo = "";
      try { building.ratings(ctx, door, { typeID: "dt-45" } as never); } catch (e) { typo = (e as Error).message; }
      ctx.report("typo", typo);
    });
    expect(reports.noType).toEqual(["Fire resistance: 45-minute now, none with no type."]);
    expect(reports.missing).toMatch(/No element type "nope"/);
    expect(reports.typo).toMatch(/Unknown building\.ratings option "typeID"/);
  });
});
