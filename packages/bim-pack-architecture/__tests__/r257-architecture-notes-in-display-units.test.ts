/**
 * @jest-environment node
 *
 * Issue #257, part 2: the Architecture add-on's guard check prints lengths
 * in the units it is asked for (the model's `settings.unitSystem`; feet and
 * inches by default), through the kernel's `lengthText`.
 *
 * Before the change a low guard read "Guard height 864 mm is below IBC
 * 1015.3 commercial minimum (1067 mm / 42")": millimetres and inches in one
 * sentence, whatever the model's units.
 */
import { DEFAULT_SETTINGS, executeCommand, unitSystemOf, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_PACK, RAILING_KIND, asRailing, railingCompliance } from "../src";

const FT = 304.8;
const IN = 25.4;

function lowOpenGuard(heightMm = Math.round(34 * IN)): ModelState {
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    {
      type: "create_element",
      elementId: "rail-bad",
      levelId: "L1",
      kind: RAILING_KIND,
      placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6 * FT, y: 0 } },
      values: { "architecture.railing_style": "picket", "architecture.railing_height_mm": heightMm, "architecture.baluster_spacing_mm": Math.round(6 * IN) },
    },
  ];
  let model: ModelState = { modelId: "r257-railing", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of commands) {
    const r = executeCommand(model, command);
    if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
    model = r.model;
  }
  return model;
}

describe("r257 architecture notes in display units", () => {
  it("a low guard with wide pickets: feet and inches, or millimetres for a metric model", () => {
    withPackSet(PackSet.create([ARCHITECTURE_PACK]), () =>
      withUpgradePolicy(
        () => true,
        () => {
          const model = lowOpenGuard();
          const rail = asRailing(model.elements["rail-bad"]!);
          if (!rail) throw new Error("no railing");
          expect(railingCompliance(rail, model.elements, unitSystemOf(model)).issues).toEqual([
            `Guard height 2'-10" is below the IBC 1015.3 commercial minimum (3'-6")`,
            `Clear opening 0'-5 1/4" exceeds the IBC 1015.4 4" sphere limit (0'-4")`,
          ]);
          const metric = { ...model.settings, unitSystem: "metric" as const };
          expect(railingCompliance(rail, model.elements, unitSystemOf(metric)).issues).toEqual([
            "Guard height 864 mm is below the IBC 1015.3 commercial minimum (1 067 mm)",
            `Clear opening 134 mm exceeds the IBC 1015.4 4" sphere limit (102 mm)`,
          ]);
        },
      ),
    );
  });

  it("a guard as high as the minimum the text names passes", () => {
    withPackSet(PackSet.create([ARCHITECTURE_PACK]), () =>
      withUpgradePolicy(
        () => true,
        () => {
          // The text says 3'-6" (and 1 067 mm): a 42" guard meets it.
          const model = lowOpenGuard(42 * IN);
          const guard = asRailing(model.elements["rail-bad"]!);
          if (!guard) throw new Error("no railing");
          expect(railingCompliance(guard, model.elements).commercialGuardOk).toBe(true);
        },
      ),
    );
  });
});
