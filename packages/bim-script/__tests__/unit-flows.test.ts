/**
 * @jest-environment node
 *
 * `mechanical.unitFlows` (idea 268, "A system's terminal flow checked against
 * its unit"): the terminals' flows summed over the joins out of each unit's
 * source connector, printed beside the unit's scheduled flow. Before this,
 * nothing reported it; it was found by hand.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, equipment, KIT_EXAMPLE_SOURCES, mechanical, parts, routes, runScript, sliceModel, units, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import example from "../examples/unit-terminal-flow";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

function emptyModel(): ModelState {
  const m: ModelState = { modelId: "unit-flows", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(
    () => true,
    () => {
      const res = executeCommand(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
      if (!res.ok) throw new Error(res.error.message);
      return res.model;
    },
  );
}

async function reports(script: ScriptDefinition): Promise<Record<string, unknown>> {
  const slice = sliceModel(emptyModel(), script.manifest.reads, [], SERVER_FEATURES);
  const output = (await runScript(script, { slice, values: {}, scriptHash: "sha256:unit-flows" })) as ScriptOutput;
  return Object.fromEntries((output.report ?? []).map((r) => [r.label, r.value]));
}

/** HP-1 (2,000 CFM on its outlet) with a trunk, three 500 CFM diffusers and, when `grille`, a fourth terminal with no flow set. */
function heatPump(options: { readonly scheduled?: Record<string, number>; readonly grille?: boolean }): ScriptDefinition {
  return defineScript({
    kind: "route",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const hp = parts.part("Heat pump", { type: "2,000 CFM", category: "mechanical_equipment" });
      hp.box({ length: units.in(48), width: units.in(30), height: units.in(24) });
      hp.connector("front", { id: "supply", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect", width: units.in(16), height: units.in(12), role: "source", flow: 2000 });
      const grille = parts.part("Sidewall grille", { type: "no flow set", category: "air_terminal" });
      grille.box({ length: units.in(12), width: units.in(12), height: units.in(6) });
      grille.connector("top", { id: "neck", label: "Neck", domain: "duct", systemKind: "supply_air", shape: "round", diameter: units.in(8), role: "load" });
      ctx.edit({ type: "save_part_types", label: "Test types", types: [{ typeId: "test.hp", definition: hp.build() }, { typeId: "test.grille", definition: grille.build() }] });
      const unit = equipment.place(ctx, { level: "L1", type: "test.hp", at: at(2, 10), height: ft(10), mark: "HP-1" });
      const trunk = routes.along(ctx, { level: "L1", domain: "duct", size: routes.rect(units.in(16), units.in(12)), system: { id: "sa-hp1", kind: "supply_air", name: "HP-1 supply" }, from: unit.connector("supply"), points: [at(44, 10)] });
      const from = [12, 20, 28].map((x, i) => ({ part: equipment.place(ctx, { level: "L1", type: "builtin:supply-diffuser-24@1", at: at(x, 10), height: ft(9), mark: `SD-${i + 1}` }), cfm: 500 }));
      const fourth = options.grille
        ? { part: equipment.place(ctx, { level: "L1", type: "test.grille", at: at(36, 10), height: ft(9), mark: "SG-1" }) }
        : { part: equipment.place(ctx, { level: "L1", type: "builtin:supply-diffuser-24@1", at: at(36, 10), height: ft(9), mark: "SD-4" }), cfm: 500 };
      mechanical.connectDiffusers(ctx, { from: [...from, fourth], into: trunk.segment(1) });
      const flows = mechanical.unitFlows(ctx, { units: ["HP-1"], ...(options.scheduled ? { scheduled: options.scheduled } : {}) });
      ctx.report("row", flows.units[0]);
      ctx.report("summary", flows.summary);
    },
  });
}

describe("mechanical.unitFlows", () => {
  it("the worked example: four 500 CFM diffusers sum to HP-1's 2,000 CFM scheduled on its outlet", async () => {
    expect(KIT_EXAMPLE_SOURCES["unit-terminal-flow"]).toBeDefined();
    const r = await reports(example);
    expect(r["HP-1"]).toEqual({ connected: 2000, scheduled: 2000, from: "connector", state: "matches", line: "HP-1 supply air: 2000 CFM from 4 terminals, scheduled 2000 CFM (connector): matches" });
  });

  it("a schedule passed in is used over the unit's own value, and a shortfall is printed in the flow's unit", async () => {
    const r = await reports(heatPump({ scheduled: { "HP-1": 2400 } }));
    const row = r.row as { connectedFlow: number; scheduledFlow: number; scheduledFrom: string; difference: number; state: string; line: string; terminals: { name: string; flow: number }[] };
    expect(row.connectedFlow).toBe(2000);
    expect(row.scheduledFrom).toBe("given");
    expect(row.difference).toBe(-400);
    expect(row.state).toBe("under");
    expect(row.line).toBe("HP-1 supply air: 2000 CFM from 4 terminals, scheduled 2400 CFM (given): 400 CFM short");
    expect(row.terminals.map((t) => t.name)).toEqual(["SD-1", "SD-2", "SD-3", "SD-4"]);
  });

  it("a terminal with no flow is unknown, never zero: the sum is a lower bound and the unit is not compared", async () => {
    const r = await reports(heatPump({ grille: true }));
    const row = r.row as { connectedFlow: number; unknownTerminals: number; difference: number | null; state: string; line: string };
    expect(row.connectedFlow).toBe(1500);
    expect(row.unknownTerminals).toBe(1);
    expect(row.difference).toBeNull();
    expect(row.state).toBe("unknown");
    expect(row.line).toBe("HP-1 supply air: at least 1500 CFM from 4 terminals (1 with no flow set), scheduled 2000 CFM (connector): not compared");
    expect(r.summary).toBe("1 unit outlet: 0 match their scheduled flow, 0 do not, 1 could not be compared.");
  });
});
