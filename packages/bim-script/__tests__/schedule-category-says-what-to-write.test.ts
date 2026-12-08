/**
 * @jest-environment node
 *
 * A schedule asked for by a category it doesn't have is refused in words that
 * give the call that would work, instead of a schema path
 * (`commands.0.props.scheduleV2.source.classes.0: Invalid input`). Idea #399,
 * "A first-hour script kit: refusals that say what to write".
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, defineScript, documents, runScript, sliceModel, units, type ScheduleSpec, type ScriptContext } from "../src";

const FEATURES = [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE];
const empty = (): ModelState => ({ modelId: "schedule-category", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function stopped(body: (ctx: ScriptContext) => void): Promise<string> {
  const script = defineScript({
    kind: "layout",
    reads: { all: true },
    parameters: {},
    run(ctx) {
      ctx.label("Schedule category");
      body(ctx);
    },
  });
  return runScript(script, { slice: sliceModel(empty(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:schedule-category" }).then(
    () => "",
    (e: Error) => e.message,
  );
}

/** What a person writes on a first try: the plain-JS shape the types would catch. */
const asSpec = (spec: object) => spec as unknown as ScheduleSpec;

describe("documents.schedule says what to write for a category it doesn't have", () => {
  beforeAll(() => installFirstPartyAddOns());

  it('points category: "door" at classes: ["arch.door"]', async () => {
    const message = await stopped((ctx) => documents.schedule(ctx, asSpec({ name: "Doors", category: "door", columns: ["mark"] })));
    expect(message).toMatch(/documents\.schedule has no category "door"\./);
    expect(message).toContain('classes: ["arch.door"]');
    expect(message).toMatch(/category takes: mechanical_equipment, air_terminal, /);
    expect(message).not.toMatch(/scheduleV2|Invalid input/);
  });

  it("reads a plural the same way", async () => {
    const message = await stopped((ctx) => documents.schedule(ctx, asSpec({ name: "Doors", category: "doors", columns: ["mark"] })));
    expect(message).toContain('classes: ["arch.door"]');
  });

  it("asks for classes or a category when neither is given", async () => {
    const message = await stopped((ctx) => documents.schedule(ctx, asSpec({ name: "Doors", columns: ["mark"] })));
    expect(message).toMatch(/documents\.schedule needs `classes` .* or `category`/);
    expect(message).toMatch(/documents\.scheduleFields\(ctx\) lists every class/);
  });

  it("still builds a schedule of a real category, and the classes form the message gives works", async () => {
    const message = await stopped((ctx) => {
      documents.schedule(ctx, { name: "Equipment", category: "mechanical_equipment", columns: ["mark"] });
      const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      const wall = building.wall(ctx, { level, from: { x: units.mm(0), y: units.mm(0) }, to: { x: units.mm(4000), y: units.mm(0) }, thickness: units.mm(150), height: units.mm(3000) });
      building.door(ctx, { wall, along: units.mm(2000), width: units.mm(900), mark: "D1", fireRating: "20 min" });
      const doors = documents.schedule(ctx, { name: "Doors", classes: ["arch.door"], columns: ["mark", "fire_rating"] });
      const row = documents.scheduleRows(ctx, doors).rows.find((r) => r.cells.mark === "D1");
      if (!String(row?.cells.fire_rating ?? "").startsWith("20")) throw new Error(`Door D1 should show its rating, got ${JSON.stringify(row?.cells)}`);
    });
    expect(message).toBe("");
  });
});
