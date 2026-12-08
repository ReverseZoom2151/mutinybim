/**
 * @jest-environment node
 *
 * A kit helper refuses an option it doesn't read, naming it and the closest
 * real one, instead of building the element with the option quietly left out
 * (idea #129, "Strict inputs: unknown options and keys are refused").
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";

const FEATURES = [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, KINDS_ADDON_SHAPES_FEATURE];
const empty = (): ModelState => ({ modelId: "strict-kit-options", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const at = (x: number) => ({ x: units.mm(x), y: units.mm(0) });

function run(body: (ctx: ScriptContext) => void) {
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      ctx.label("Strict kit options");
      body(ctx);
    },
  });
  return runScript(script, { slice: sliceModel(empty(), script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:strict-kit-options" });
}

function twoLevels(ctx: ScriptContext): string {
  building.level(ctx, { name: "Level 2", elevation: units.mm(3600), id: "L2" });
  return building.level(ctx, { name: "Level 1", elevation: units.mm(0), id: "L1" });
}

describe("kit helpers refuse options they don't read", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("refuses building.stair with a misspelt width, naming the key and the right one", async () => {
    const out = run((ctx) => {
      const level = twoLevels(ctx);
      // The spelling a person types by mistake: the type system is bypassed the way a plain-JS script would.
      building.stair(ctx, { level, from: at(0), to: at(4000), widht: units.mm(1200) } as unknown as Parameters<typeof building.stair>[1]);
    });
    const message = await out.then(() => "", (e: Error) => e.message);
    expect(message).toMatch(/building\.stair has no option "widht" \(did you mean "width"\?\), so it would be ignored/);
    expect(message).toMatch(/building\.stair takes: level, from, to, width, /);
  });

  it("refuses building.level with an option it has no use for", async () => {
    await expect(
      run((ctx) => {
        building.level(ctx, { name: "Level 1", elevation: units.mm(0), role: "ground" } as unknown as Parameters<typeof building.level>[1]);
      }),
    ).rejects.toThrow(/building\.level has no option "role", so it would be ignored/);
  });

  it("names a key typed in the wrong case", async () => {
    await expect(
      run((ctx) => {
        const level = twoLevels(ctx);
        building.stair(ctx, { level, from: at(0), to: at(4000), FlightRisers: [10, 10] } as unknown as Parameters<typeof building.stair>[1]);
      }),
    ).rejects.toThrow(/"FlightRisers" \(did you mean "flightRisers"\?\)/);
  });

  it("still builds a stair whose options are all real, and leaves an option set to undefined alone", async () => {
    const out = await run((ctx) => {
      const level = twoLevels(ctx);
      building.stair(ctx, { level, from: at(0), to: at(4000), width: units.mm(1200), topLevel: "L2", material: undefined });
    });
    expect(out.kind).toBe("edits");
    if (out.kind !== "edits") return;
    const stair = out.batches.flatMap((b) => b.commands).find((c) => c.type === "create_element" && c.kind === "architecture.stair");
    expect(stair).toMatchObject({ size: { widthMm: 1200 } });
  });
});
