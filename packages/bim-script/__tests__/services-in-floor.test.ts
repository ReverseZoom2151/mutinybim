// SPDX-License-Identifier: Apache-2.0
/** checks.servicesIn on a floor slab, an opening through one, and a ceiling with the space over it. */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { CEILINGS_FEATURE, DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, routes, runScript, sliceModel, units, type ScriptContext, type ServiceInZone } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { measureIn } from "@permitzip/bim-units";

installFirstPartyAddOns();
const { ft, in: inch } = units;

const empty = (): ModelState => ({ modelId: "services-in-floor", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(read: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { read(ctx); ctx.report("done", true); ctx.label("Read services in a floor"); } });
  return runScript(script, { slice: sliceModel(empty(), script.manifest.reads, [], [...SERVER_FEATURES, CEILINGS_FEATURE]), values: {}, scriptHash: "sha256:services-in-floor" });
}

const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const ids = (items: readonly ServiceInZone[]) => items.map((i) => i.id);
const mm = (m: { kind: string; value: number; unit?: string } | null) => (m ? Math.round(measureIn(m as never, "mm")) : null);

/**
 * Two storeys 10 ft apart. The Level 2 floor is 8 in. thick, 20 by 20 ft, its top at 10 ft. A cold water riser goes up
 * through it at (5, 5); a 6 in. supply duct runs under it, its top 3 in. below the underside; a 4 by 4 ft
 * ceiling at 8 ft on Level 1 has the duct above it, the duct's underside 7 in. over the ceiling's.
 */
function sample(ctx: ScriptContext) {
  const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  const l2 = building.level(ctx, { name: "Level 2", elevation: ft(10) });
  const floor = building.floor(ctx, { level: l2, points: [at(0, 0), at(20, 0), at(20, 20), at(0, 20)], thickness: inch(8) });
  const riser = routes.along(ctx, {
    level: l1, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: ft(8), insulation: null,
    system: { id: "dcw", kind: "domestic_cold_water", name: "Domestic cold water" },
    points: [at(5, 5), { ...at(5, 5), height: ft(14) }],
  });
  // The riser's straight pieces (the floor's level splits it).
  const plumb = ctx.model.ofKind("run_segment").filter((el) => el.id.startsWith(riser.prefix)).map((el) => el.id).sort();
  if (plumb.length === 0) throw new Error("expected the riser's pieces");
  // A 6 in. round duct, centreline 8 in. + 3 in. + 3 in. below the floor's top: its top 3 in. under the underside.
  const duct = routes.along(ctx, {
    level: l1, domain: "duct", size: routes.round(inch(6)), height: units.mm(10 * 304.8 - 14 * 25.4), insulation: null,
    system: { id: "sa", kind: "supply_air", name: "Supply air" },
    points: [at(10, 2), at(10, 18)],
  }).segment(1);
  const ceiling = building.ceiling(ctx, { level: l1, outline: [at(8, 8), at(12, 8), at(12, 12), at(8, 12)], height: ft(8) });
  return { l1, l2, floor, riser: plumb, duct, ceiling };
}

it("lists a riser through a floor, from its top, and reaches under it with behind", async () => {
  await run((ctx) => {
    const s = sample(ctx);
    const found = checks.servicesIn(ctx, { floor: s.floor });
    expect(found.zone).toMatchObject({ kind: "floor", floorId: s.floor, face: "top", wallId: null, ceilingId: null });
    expect(ids(found.items).sort()).toEqual(s.riser);
    expect(found.items[0]).toMatchObject({ kind: "pipe", carries: "Domestic cold water" });
    expect(mm(found.items[0]!.depthFromFace)).toBe(0);
    expect(mm(found.zone.max.z)).toBe(3048);
    expect(mm(found.zone.min.z)).toBe(3048 - 203);
    // The duct is 3 in. under the underside: outside the 1 in. margin, inside 6 in. behind.
    const under = checks.servicesIn(ctx, { floor: s.floor, behind: inch(6) });
    expect(ids(under.items)).toEqual([...s.riser, s.duct]);
    expect(mm(under.items.find((i) => i.id === s.duct)!.depthFromFace)).toBe(203 + 76);
    // From the ceiling side, the duct is 3 in. below the face.
    const below = checks.servicesIn(ctx, { floor: s.floor, face: "bottom", margin: inch(4) });
    expect(below.items.find((i) => i.id === s.duct)?.gap && mm(below.items.find((i) => i.id === s.duct)!.gap)).toBe(76);
  });
});

it("reads only a region of the floor", async () => {
  await run((ctx) => {
    const s = sample(ctx);
    expect(ids(checks.servicesIn(ctx, { floor: s.floor, region: { from: at(4, 4), to: at(6, 6) } }).items).sort()).toEqual(s.riser);
    expect(checks.servicesIn(ctx, { floor: s.floor, region: { from: at(14, 14), to: at(12, 12) }, behind: ft(1) }).items).toEqual([]);
    expect(() => checks.servicesIn(ctx, { floor: s.floor, region: { from: at(30, 30), to: at(32, 32) } })).toThrow(/no plan area/);
  });
});

it("checks an opening planned in the same script: what a core through the floor would cut", async () => {
  await run((ctx) => {
    const s = sample(ctx);
    building.floorOpening(ctx, { floor: s.floor, center: at(5, 5), diameter: inch(4) });
    building.floorOpening(ctx, { floor: s.floor, center: at(15, 15), width: ft(1), depth: ft(1) });
    const core = checks.servicesIn(ctx, { floor: s.floor, openingAt: at(5, 5) });
    expect(core.zone).toMatchObject({ kind: "floor_opening", floorId: s.floor, face: "top" });
    expect(ids(core.items).sort()).toEqual(s.riser);
    expect(checks.servicesIn(ctx, { floor: s.floor, openingAt: at(15, 15) }).items).toEqual([]);
    // The floor itself leaves out its openings: the riser stands in its 4 in. hole, about 1.4 in. clear of the concrete.
    expect(checks.servicesIn(ctx, { floor: s.floor, region: { from: at(4, 4), to: at(6, 6) } }).items).toEqual([]);
    expect(ids(checks.servicesIn(ctx, { floor: s.floor, region: { from: at(4, 4), to: at(6, 6) }, margin: inch(2) }).items).sort()).toEqual(s.riser);
    expect(() => checks.servicesIn(ctx, { floor: s.floor, openingAt: at(10, 10) })).toThrow(/no opening in floor .* It has 2 openings/);
    expect(() => checks.servicesIn(ctx, { floor: s.floor, openingAt: at(5, 5), region: { from: at(4, 4), to: at(6, 6) } })).toThrow(/openingAt or region/);
    // A core at (10, 5) misses the duct under it in the slab; reaching 6 in. under the slab, it finds it.
    building.floorOpening(ctx, { floor: s.floor, center: at(10, 5), diameter: inch(6) });
    expect(checks.servicesIn(ctx, { floor: s.floor, openingAt: at(10, 5) }).items).toEqual([]);
    expect(ids(checks.servicesIn(ctx, { floor: s.floor, openingAt: at(10, 5), behind: inch(6) }).items)).toEqual([s.duct]);
  });
});

it("lists what is above a ceiling, from its underside, up to the floor over it or as far as asked", async () => {
  await run((ctx) => {
    const s = sample(ctx);
    const found = checks.servicesIn(ctx, { ceiling: s.ceiling });
    expect(found.zone).toMatchObject({ kind: "ceiling", ceilingId: s.ceiling, face: "bottom" });
    // Up to the Level 2 floor's underside, not into it.
    expect(mm(found.zone.max.z)).toBe(3048 - 203);
    expect(ids(found.items)).toEqual([s.duct]);
    // The duct's underside is 10 ft less 14 in. less 3 in., 8 ft 7 in.: 7 in. above the ceiling's.
    expect(mm(found.items[0]!.depthFromFace)).toBe(178);
    expect(checks.servicesIn(ctx, { ceiling: s.ceiling, above: inch(3) }).items).toEqual([]);
    expect(ids(checks.servicesIn(ctx, { ceiling: s.ceiling, above: inch(8) }).items)).toEqual([s.duct]);
  });
});

it("refuses zones it can't read", async () => {
  await run((ctx) => {
    const s = sample(ctx);
    expect(() => checks.servicesIn(ctx, { floor: s.ceiling })).toThrow(/no floor slab/);
    expect(() => checks.servicesIn(ctx, { ceiling: s.floor })).toThrow(/no ceiling/);
    expect(() => checks.servicesIn(ctx, { floor: s.floor, face: "left" as never })).toThrow(/"top" or "bottom"/);
    expect(() => checks.servicesIn(ctx, { floor: s.floor, ceiling: s.ceiling } as never)).toThrow(/exactly one/);
    expect(() => checks.servicesIn(ctx, { ceiling: s.ceiling, behind: ft(1) } as never)).toThrow(/behind/);
    expect(() => checks.servicesIn(ctx, { floor: s.floor, region: { from: at(1, 1), to: at(1, 5) } })).toThrow(/apart on both/);
    // Off the floor's edge with no level over it, the read needs to be told how far up to look.
    const top = building.ceiling(ctx, { level: s.l2, outline: [at(30, 1), at(32, 1), at(32, 3), at(30, 3)], height: ft(9) });
    expect(() => checks.servicesIn(ctx, { ceiling: top })).toThrow(/no floor or level above/);
    // Off the floor's edge on Level 1, it reads up to Level 2.
    const open = building.ceiling(ctx, { level: s.l1, outline: [at(30, 1), at(32, 1), at(32, 3), at(30, 3)], height: ft(8) });
    expect(mm(checks.servicesIn(ctx, { ceiling: open }).zone.max.z)).toBe(3048);
  });
});
