/**
 * @jest-environment node
 *
 * `mechanical.airBalance` counts an ERV in both air streams (idea #25 from
 * Mike's idea bank). Before the change the kit reported the ERV's 1,200 cfm of
 * exhaust only: building net −1,200 cfm and no outdoor air.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type Revision } from "@permitzip/bim-kernel";
import { defineScript, mechanical, runScript, sliceModel } from "@permitzip/bim-script";

installFirstPartyAddOns();

const IN = 25.4;
const ERV: PartTypeDefinition = {
  familyName: "Energy recovery ventilator",
  typeName: "1,000 cfm OA / 1,200 cfm EX",
  category: "mechanical_equipment",
  typeParams: [],
  typeValues: {},
  instanceParams: [
    { name: "outdoor_cfm", label: "Outdoor airflow", kind: "number", unit: "cfm" },
    { name: "exhaust_cfm", label: "Exhaust airflow", kind: "number", unit: "cfm" },
  ],
  connectors: [
    { id: "oa", label: "Outdoor air", domain: "duct", systemKind: "outside_air", position: [-400, 0, 300], direction: [-1, 0, 0], shape: "rect", width: 14 * IN, height: 10 * IN, flow: { param: "outdoor_cfm" }, flowDirection: "in", intake: "hood" },
    { id: "ea", label: "Exhaust out", domain: "duct", systemKind: "exhaust_air", position: [400, 0, 300], direction: [1, 0, 0], shape: "rect", width: 14 * IN, height: 10 * IN, flow: { param: "exhaust_cfm" }, flowDirection: "out" },
  ],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [900, 900, 600] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [900, 900] }],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "test" },
};

function modelWithErv(): ModelState {
  let model: ModelState = { modelId: "erv-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "place_part", partId: "erv1", typeId: "type-erv", partType: ERV, levelId: "L1", position: { x: 0, y: 0 }, mark: "ERV-1", values: { outdoor_cfm: 1000, exhaust_cfm: 1200 } },
  ];
  withUpgradePolicy(
    () => true,
    () => {
      for (const c of commands) {
        const r = executeCommand(model, c);
        if (!r.ok) throw new Error(r.error.message);
        model = r.model;
      }
    },
  );
  return model;
}

it("mechanical.airBalance: an ERV at 1,000 cfm outdoor air and 1,200 cfm exhaust nets −200 cfm", async () => {
  const script = defineScript({
    kind: "check",
    parameters: {},
    reads: { calc: ["mech.pressurization"] },
    run(ctx) {
      ctx.report("balance", mechanical.airBalance(ctx, { scope: "model" }).building);
    },
  });
  const model = modelWithErv();
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:erv-kit" });
  expect(output.report?.find((r) => r.label === "balance")?.value).toEqual({ netCfm: -200, exhaustCfm: 1200, makeupCfm: 0, outdoorCfm: 1000, state: "negative" });
});
