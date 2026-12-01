/**
 * @jest-environment node
 *
 * Issue #257, part 2: the Electrical add-on's proposal reasons, layout notes
 * and working-space summary print lengths in the units the model is shown in
 * (`settings.unitSystem`; feet and inches when it has none), through the
 * kernel's `lengthText`.
 *
 * Each case read in feet whatever the model's units before the change:
 * - a density proposal: "Firm preset "medium" (15' apart)", "… on 40' 6" of wall, about 13' 6" apart"
 * - a lineup too long for its room: "The lineup is 6.2 ft long and 105 ELEC CLOSET is 4 ft wide …"
 * - a working space: "4'-0" deep (condition 3, 277 V), 2'-6" wide, 6'-6" high, …"
 */
import { necEdition } from "@permitzip/bim-calc";
import { DEFAULT_SETTINGS, asRevision, builtinPartTypes, executeCommand, restaurantDiningArchitecture, type Command, type ModelState } from "@permitzip/bim-kernel";
import { RECEPTACLE_PROPOSER, necWorkingSpace, planServiceLayout, type ServiceLayoutRequest } from "@permitzip/bim-pack-electrical";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";

const FT = 304.8;
const IN = 25.4;

function metric(model: ModelState): ModelState {
  return { ...model, settings: { ...model.settings, unitSystem: "metric" } };
}

function run(model: ModelState, command: Command): ModelState {
  const r = executeCommand(model, command);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}

function dining(): ModelState {
  const empty: ModelState = { modelId: "r257-dining", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(run(empty, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 }), restaurantDiningArchitecture("lvl-1"));
}

const duplex = builtinPartTypes().find((t) => t.id === "builtin:duplex-receptacle@1");

describe("r257 electrical notes in display units", () => {
  it("a density proposal: spacing and wall lengths in feet and inches, or in millimetres on a metric model", () => {
    if (!duplex) throw new Error("no starter duplex receptacle");
    const request = { typeId: duplex.id, roomIds: ["rest-dining"], options: { mode: "density", preset: "medium" } };
    const propose = (model: ModelState) => {
      const answer = RECEPTACLE_PROPOSER.propose(model, request);
      if ("refused" in answer) throw new Error(answer.refused);
      return answer;
    };
    const imperial = propose(dining());
    expect(imperial.ghosts[0]?.cite).toBe(`Firm preset "medium" (15'-0" apart): not a code minimum`);
    expect(imperial.summary).toMatch(/; about 15'-0" apart on the walls$/);
    for (const g of imperial.ghosts) expect(g.reason).toMatch(/: \d+ on \d+'-\d+(?: \d+\/\d+)?" of wall, about \d+'-\d+(?: \d+\/\d+)?" apart$/);

    const inMetric = propose(metric(dining()));
    expect(inMetric.ghosts[0]?.cite).toBe(`Firm preset "medium" (4 572 mm apart): not a code minimum`);
    expect(inMetric.summary).toMatch(/; about 4 572 mm apart on the walls$/);
    for (const g of inMetric.ghosts) expect(g.reason).toMatch(/: \d+ on \d[\d ]* mm of wall, about \d[\d ]* mm apart$/);
  });

  it("a lineup too long and too shallow for its room says so in the model's units", () => {
    const b = new Building();
    b.ok({
      type: "add_architecture",
      levelId: "lvl-1",
      walls: [],
      openings: [],
      casework: [],
      rooms: [{ roomId: "rm-closet", number: "105", name: "ELEC CLOSET", outline: [{ x: 70 * FT, y: 0 }, { x: 74 * FT, y: 0 }, { x: 74 * FT, y: 3 * FT }, { x: 70 * FT, y: 3 * FT }] }],
    });
    const request: ServiceLayoutRequest = {
      levelId: "lvl-1",
      roomId: "rm-closet",
      serviceA: 400,
      system: "208Y/120",
      equipment: [
        { kind: "panel", name: "L1", fedFrom: "MDP", busA: 225, mains: "MCB" },
        { kind: "panel", name: "L2", fedFrom: "MDP", busA: 100 },
      ],
    };
    const notes = (model: ModelState): readonly string[] => {
      const plan = planServiceLayout(model, request);
      if (!plan.ok) throw new Error(plan.reason);
      return plan.notes;
    };
    const imperial = notes(b.head);
    expect(imperial).toContainEqual(expect.stringMatching(/^The lineup is \d+'-\d+(?: \d+\/\d+)?" long and 105 ELEC CLOSET is 4'-0" wide; it runs past the east wall/));
    expect(imperial).toContain(`105 ELEC CLOSET leaves less than 3'-0" of working space in front of the gear (NEC 110.26(A)(1)).`);
    const inMetric = notes(metric(b.head));
    expect(inMetric).toContainEqual(expect.stringMatching(/^The lineup is \d[\d ]* mm long and 105 ELEC CLOSET is 1 219 mm wide; it runs past the east wall/));
    expect(inMetric).toContain("105 ELEC CLOSET leaves less than 915 mm of working space in front of the gear (NEC 110.26(A)(1)).");
  });

  it("a working space's summary reads in the units it is asked for", () => {
    const nec = necEdition("2023");
    const input = { voltageToGround: 277, condition: 3 as const, equipmentWidthMm: 20 * IN, equipmentHeightMm: 60 * IN };
    const summary = (units?: "metric") => {
      const r = necWorkingSpace(nec, { ...input, ...(units ? { units } : {}) });
      if (!r.ok) throw new Error(r.reason);
      return r.space.summary;
    };
    expect(summary()).toMatch(/^4'-0" deep \(condition 3, 277 V\), 2'-6" wide, 6'-6" high, /);
    expect(summary("metric")).toMatch(/^1 220 mm deep \(condition 3, 277 V\), 762 mm wide, 1 982 mm high, /);
  });
});
