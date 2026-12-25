// SPDX-License-Identifier: Apache-2.0
/**
 * checks.servicesIn: what runs inside a wall, an opening or a box. The Showcase's G-950 table is recorded
 * from this read; when the Showcase changes, rerun with
 * RECORD_HIDDEN_SERVICES=1 npx jest packages/bim-script/__tests__/services-in.test.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel, HIDDEN_SERVICES_REGION, HIDDEN_SERVICES_WALL, RECORDED_HIDDEN_SERVICES, type HiddenServiceRow } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, executeCommand, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, checks, defineScript, equipment, routes, runScript, sliceModel, units, type ScriptContext, type ServiceInZone } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { measureIn } from "@permitzip/bim-units";

installFirstPartyAddOns();
const { ft, in: inch } = units;
const RECORDING = join(__dirname, "../../bim-first-party/src/seed/showcase-hidden-services.recorded.ts");

const empty = (): ModelState => ({ modelId: "services-in", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(model: ModelState, read: (ctx: ScriptContext) => void, reads: object = { all: true }) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { read(ctx); ctx.report("done", true); ctx.label("Read services in a zone"); } });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:services-in" });
}

/** An 8 in. wall along x with a cold water pipe through it, a duct parallel to it 3 in. off its north face, and a switch on a panel circuit in it. */
function sample(ctx: ScriptContext) {
  const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
  const wall = building.wall(ctx, { level, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(8), height: ft(10) });
  const pipe = routes.along(ctx, {
    level, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: ft(4), insulation: null,
    system: { id: "dcw", kind: "domestic_cold_water", name: "Domestic cold water" },
    points: [{ x: ft(5), y: ft(-3) }, { x: ft(5), y: ft(3) }],
  }).segment(1);
  // A 6 in. duct whose side is 3 in. off the wall's north face (4 in. from the centreline plus 3 in. plus its 3 in. radius).
  const duct = routes.along(ctx, {
    level, domain: "duct", size: routes.round(inch(6)), height: ft(4), insulation: null,
    system: { id: "sa", kind: "supply_air", name: "Supply air" },
    points: [{ x: ft(8), y: inch(10) }, { x: ft(14), y: inch(10) }],
  }).segment(1);
  const panel = equipment.place(ctx, { id: "lp-1", level, type: "builtin:panelboard-225@1", mark: "LP-1", at: { x: ft(30), y: ft(10) } });
  const sw = equipment.place(ctx, { id: "sw-1", level, type: "builtin:switch-dimmer@1", mark: "SD-1", at: { x: ft(16), y: ft(0) }, height: ft(4) });
  ctx.edit({ type: "create_service_link", linkId: "ckt-3", sourceId: panel.id, positions: [3], electrical: { ratingA: 20 }, description: "Lighting", members: [{ elementId: sw.id }] });
  return { wall, pipe, duct, switchId: sw.id };
}

const ids = (items: readonly ServiceInZone[]) => items.map((i) => i.id);
const mm = (m: { kind: string; value: number; unit?: string } | null) => (m ? Math.round(measureIn(m as never, "mm")) : null);

it("lists a pipe through the wall with its system, what it carries, its size and depth", async () => {
  await run(empty(), (ctx) => {
    const s = sample(ctx);
    const found = checks.servicesIn(ctx, { wall: s.wall, region: { from: ft(3), to: ft(7), bottom: ft(2), top: ft(6) } });
    expect(ids(found.items)).toEqual([s.pipe]);
    expect(found.items[0]).toMatchObject({ element: "run_segment", kind: "pipe", system: "Domestic cold water", systemId: "dcw", carries: "Domestic cold water", circuits: [] });
    expect(found.items[0]!.size).toMatch(/1"/);
    expect(mm(found.items[0]!.depthFromFace)).toBe(0);
    expect(mm(found.items[0]!.gap)).toBe(0);
    expect(found.zone).toMatchObject({ kind: "wall", wallId: s.wall, face: "left" });
    expect(found.note).toMatch(/never says one is off/);
  });
});

it("leaves out a duct just past the margin and lists it once the margin reaches it", async () => {
  await run(empty(), (ctx) => {
    const s = sample(ctx);
    const region = { from: ft(9), to: ft(13), bottom: ft(2), top: ft(6) };
    expect(ids(checks.servicesIn(ctx, { wall: s.wall, region }).items)).toEqual([]);
    expect(ids(checks.servicesIn(ctx, { wall: s.wall, region, margin: inch(2.9) }).items)).toEqual([]);
    const near = checks.servicesIn(ctx, { wall: s.wall, region, margin: inch(3.1) });
    expect(ids(near.items)).toEqual([s.duct]);
    expect(mm(near.items[0]!.gap)).toBe(76);
    expect(near.items[0]).toMatchObject({ kind: "duct", carries: "Supply air" });
    // Looking behind the far face from the south finds it too, past the wall's whole thickness.
    const behind = checks.servicesIn(ctx, { wall: s.wall, face: "right", region, behind: inch(4), margin: inch(0) });
    expect(ids(behind.items)).toEqual([s.duct]);
    expect(mm(behind.items[0]!.depthFromFace)).toBe(279);
  });
});

it("says which panel circuit an electrical item is on, never whether it is off", async () => {
  await run(empty(), (ctx) => {
    const s = sample(ctx);
    const found = checks.servicesIn(ctx, { wall: s.wall, region: { from: ft(15), to: ft(17), bottom: ft(3), top: ft(5) } });
    expect(ids(found.items)).toEqual([s.switchId]);
    expect(found.items[0]).toMatchObject({ element: "part", kind: "electrical_device", circuits: [{ linkId: "ckt-3", panel: "LP-1", panelId: "lp-1", positions: [3], circuit: "LP-1-3" }] });
    expect(JSON.stringify(found.items)).not.toMatch(/de-?energi[sz]ed|is off\b/i);
  });
});

it("returns nothing for a box with nothing inside", async () => {
  await run(empty(), (ctx) => {
    sample(ctx);
    const found = checks.servicesIn(ctx, { box: { min: { x: ft(40), y: ft(40), z: ft(0) }, max: { x: ft(44), y: ft(44), z: ft(8) } } });
    expect(found.items).toEqual([]);
    expect(found.zone).toMatchObject({ kind: "box", wallId: null, face: null });
  });
});

it("lists what a wall opening planned in the same script would cut", async () => {
  await run(empty(), (ctx) => {
    const s = sample(ctx);
    const sleeve = building.wallOpening(ctx, { wall: s.wall, along: ft(5), sill: ft(3.5), width: inch(12), height: inch(12), mark: "NEW-1" });
    const hit = checks.servicesIn(ctx, { opening: sleeve, margin: inch(0) });
    expect(hit.zone).toMatchObject({ kind: "opening", wallId: s.wall, openingId: sleeve });
    expect(ids(hit.items)).toEqual([s.pipe]);
    const clear = building.wallOpening(ctx, { wall: s.wall, along: ft(11), sill: ft(7), width: inch(12), height: inch(12), mark: "NEW-2" });
    expect(checks.servicesIn(ctx, { opening: clear, margin: inch(0) }).items).toEqual([]);
  });
});

it("refuses a partial read, so a pipe left out of the slice never reads as nothing there", async () => {
  // Leave a real record out of the slice. An empty model would still be complete.
  const seeded = executeCommand(empty(), { type: "create_space", spaces: [{ spaceId: "room", name: "Room", number: "1" }] });
  if (!seeded.ok) throw new Error(seeded.error.message);
  await expect(run(seeded.model, (ctx) => {
    checks.servicesIn(ctx, { box: { min: { x: ft(0), y: ft(0), z: ft(0) }, max: { x: ft(1), y: ft(1), z: ft(1) } } });
  }, { levels: true, kinds: ["wall"] })).rejects.toThrow(/reads: \{ all: true \}/);
});

it("refuses a zone it can't read, in words", async () => {
  await run(empty(), (ctx) => {
    const s = sample(ctx);
    expect(() => checks.servicesIn(ctx, { wall: "nope" })).toThrow(/no wall nope/);
    expect(() => checks.servicesIn(ctx, { wall: s.wall, box: { min: { x: ft(0), y: ft(0), z: ft(0) }, max: { x: ft(1), y: ft(1), z: ft(1) } } } as never)).toThrow(/exactly one/);
    expect(() => checks.servicesIn(ctx, { wall: s.wall, region: { from: ft(5), to: ft(4), bottom: ft(1), top: ft(2) } })).toThrow(/past region.from/);
    expect(() => checks.servicesIn(ctx, { opening: s.pipe })).toThrow(/not in a wall/);
  });
});

/** The G-950 table's rows, as the Showcase prints them. */
function sheetRows(items: readonly ServiceInZone[]): HiddenServiceRow[] {
  return items.map((i) => ({
    id: i.id, kind: i.kind.replaceAll("_", " "), what: i.carries ?? i.name, size: i.size ?? "",
    depth: i.depthFromFace ? `${(measureIn(i.depthFromFace, "mm") / 25.4).toFixed(1)} in` : "",
    circuit: i.circuits.map((c) => c.circuit).join(", "),
  }));
}

it("matches the Showcase G-950 table: the read on the finished Showcase", async () => {
  const model = createShowcaseDemoModel("services-in-showcase");
  let rows: HiddenServiceRow[] = [];
  await run(model, (ctx) => {
    const r = HIDDEN_SERVICES_REGION;
    rows = sheetRows(checks.servicesIn(ctx, { wall: HIDDEN_SERVICES_WALL, face: "left", region: { from: ft(r.from), to: ft(r.to), bottom: ft(r.bottom), top: ft(r.top) } }).items);
  });
  if (process.env.RECORD_HIDDEN_SERVICES === "1") {
    writeFileSync(RECORDING, [
      "// SPDX-License-Identifier: Apache-2.0",
      "// Recorded from checks.servicesIn on the Showcase by packages/bim-script/__tests__/services-in.test.ts. Don't edit it by hand.",
      'import type { HiddenServiceRow } from "./showcase-hidden-services";',
      "",
      `export const RECORDED_HIDDEN_SERVICES: readonly HiddenServiceRow[] = ${JSON.stringify(rows, null, 2)};`,
      "",
    ].join("\n"));
  }
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.some((row) => row.circuit)).toBe(true);
  expect(RECORDED_HIDDEN_SERVICES).toEqual(rows);
}, 180_000);
