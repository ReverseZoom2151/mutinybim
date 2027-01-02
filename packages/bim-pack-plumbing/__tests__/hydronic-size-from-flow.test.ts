// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Heating and chilled water pipe sized from its flow (#4851): each pipe the smallest listed size within
 * 4 ft of head per 100 ft and 4, 6 or 8 ft/s by size. The issue's worked example: coils at 5, 15 and 30 gpm
 * on a 50 gpm main, all drawn 2 in. steel.
 *
 * Steel Sch 40, C 120, roughness 0.045 mm; water at 180 °F for Darcy-Weisbach:
 *
 * | Pipe | gpm | Hazen-Williams | Darcy-Weisbach |
 * | --- | --- | --- | --- |
 * | C-1 branch | 5 | 1" (3/4" is 7.5 ft/100 ft) | 1" (3/4" is 5.4) |
 * | C-2 branch | 15 | 1-1/2" (1-1/4" is 4.6) | 1-1/4" (3.2 ft/100 ft, 3.2 ft/s) |
 * | Main | 50 | 2-1/2" (2" is 6.0) | 2-1/2" (2" is 4.2 ft/100 ft and 4.8 ft/s over 4) |
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { asElementId, executeCommand, sheetDependsOn, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { hydronicPumpHeadInput, runHydronicPumpHead } from "@permitzip/bim-pack-mechanical";
import { evaluateCalcSheet } from "@permitzip/bim-kernel/calc-sheets";
import { HYDRONIC_PIPE_SIZING_TEMPLATE_ID, hydronicPipeSizingSpec, hydronicFrictionFtPer100Ft, PipeHydraulicsEngine, pipeSizeCommandFrom, pipeSizingService, plumbingSettingsEntrySchema, sizeHydronicSystem, type PipeSystemSizing } from "../src";
import { COILS, loop, PLANT } from "./fixtures/hydronic-loop";

beforeAll(() => installFirstPartyAddOns());

const registry = builtinCalcRegistry();

function run(model: ModelState, command: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}
function size(model: ModelState, systemId: string): PipeSystemSizing {
  const r = registry.run({ calc: "plumbing.size_system", inputs: { system_id: systemId }, model, state: "VA" });
  if (!r.ok) throw new Error(r.reason);
  return r.run.detail as PipeSystemSizing;
}
const proposed = (s: PipeSystemSizing) => Object.fromEntries(s.proposals.map((p) => [p.segmentId.replace(/^(supply|return)-/, ""), p.proposed]));
const method = (m: ModelState, frictionMethod: "darcy" | "hazen_williams", waterTempF = 180) =>
  ["supply", "return"].reduce((acc, systemId) => run(acc, { type: "set_system_design", systemId, design: { pipe: { frictionMethod, waterTempF } } }), m);

/** Steel Sch 40 inside diameters, in. */
const ID_IN: Record<string, number> = { "3/4": 0.824, "1": 1.049, "1-1/4": 1.38, "1-1/2": 1.61, "2": 2.067, "2-1/2": 2.469 };

/** Hazen-Williams in its head form, written out: h = 0.2083 (100/C)^1.852 Q^1.852 / d^4.8655 ft per 100 ft. */
const hazenFt = (gpm: number, idIn: number, c = 120) => (0.2083 * (100 / c) ** 1.852 * gpm ** 1.852) / idIn ** 4.8655;
/** Darcy-Weisbach with Swamee-Jain, for water at 180 °F (nu 3.52e-6 ft²/s), roughness 0.045 mm. */
function darcyFt(gpm: number, idIn: number): number {
  const d = idIn / 12;
  const v = gpm / 448.831 / ((Math.PI * d * d) / 4);
  const re = (v * d) / 3.52e-6;
  const f = 0.25 / Math.log10(0.045 / 304.8 / (3.7 * d) + 5.74 / re ** 0.9) ** 2;
  return (f * (100 / d) * v * v) / (2 * 32.174);
}
const fps = (gpm: number, idIn: number) => gpm / 448.831 / ((Math.PI * (idIn / 12) ** 2) / 4);

describe("hydronic pipe sized from its flow (plumbing.size_system)", () => {
  it("takes heating and chilled water supply and return, and still refuses condensate", () => {
    for (const kind of ["heating_water_supply", "heating_water_return", "chilled_water_supply", "chilled_water_return", "hydronic_supply", "hydronic_return"] as const) {
      expect(pipeSizingService(kind)).toBe("hydronic");
    }
    expect(pipeSizingService("condensate")).toEqual({ reason: expect.stringMatching(/no sizing method yet/) });
  });

  it.each([["supply"], ["return"]])("sizes the worked example's %s by Hazen-Williams: 1\", 1-1/2\", 2-1/2\"", (systemId) => {
    const sizing = size(method(loop(PLANT, COILS), "hazen_williams"), systemId);
    expect(sizing.service).toBe("hydronic");
    expect(sizing.hydronic).toMatchObject({ frictionMethod: "hazen_williams", frictionMethodFrom: "system", maxFrictionFtPer100Ft: 4, peakGpm: 50 });
    expect(proposed(sizing)).toEqual({ "C-1-s1": "1", "C-2-s1": "1-1/2", "main-s1": "2-1/2" });
  });

  it.each([["supply"], ["return"]])("sizes the worked example's %s by Darcy-Weisbach at 180 °F: 1\", 1-1/4\", 2-1/2\"", (systemId) => {
    const sizing = size(method(loop(PLANT, COILS), "darcy"), systemId);
    expect(sizing.hydronic).toMatchObject({ frictionMethod: "darcy", waterTempF: 180, waterTempFrom: "system" });
    expect(proposed(sizing)).toEqual({ "C-1-s1": "1", "C-2-s1": "1-1/4", "main-s1": "2-1/2" });
    const main = sizing.proposals.find((p) => p.segmentId.endsWith("main-s1"));
    // 2 in. is within 4.2 ft/100 ft by a hair but 4.8 ft/s is over its 4 ft/s: friction alone would not move it.
    expect(main).toMatchObject({ change: "up", current: "2", velocityLimitFps: 6 });
    expect(sizing.findings.filter((f) => f.code === "undersized_pipe").map((f) => f.elementId).sort()).toEqual([`${systemId}-main-s1`]);
    expect(sizing.findings.map((f) => f.code)).not.toContain("water_temp_assumed");
  });

  it("matches friction and velocity worked out by hand, and Mechanical's pump head solver, on every size it weighed", () => {
    for (const [gpm, sizes] of [[5, ["3/4", "1"]], [15, ["1-1/4", "1-1/2"]], [50, ["2", "2-1/2"]]] as const) {
      for (const s of sizes) {
        const id = ID_IN[s] ?? 0;
        const idMm = id * 25.4;
        expect(hydronicFrictionFtPer100Ft("hazen_williams", gpm, idMm, 0.045, 120, 180)).toBeCloseTo(hazenFt(gpm, id), 0);
        expect(Math.abs(hydronicFrictionFtPer100Ft("hazen_williams", gpm, idMm, 0.045, 120, 180) / hazenFt(gpm, id) - 1)).toBeLessThan(0.02);
        expect(Math.abs(hydronicFrictionFtPer100Ft("darcy", gpm, idMm, 0.045, 120, 180) / darcyFt(gpm, id) - 1)).toBeLessThan(0.03);
      }
    }
    const mech = runHydronicPumpHead(hydronicPumpHeadInput.parse({
      temp_f: 180, pipe_material: "steel_sch40",
      segments: [[5, 1], [15, 1.25], [50, 2], [50, 2.5]].map(([flow_gpm, nominal_size_in], i) => ({ id: `S${i}`, label: `S${i}`, flow_gpm, length_ft: 100, nominal_size_in })),
    }));
    const ours = [[5, "1"], [15, "1-1/4"], [50, "2"], [50, "2-1/2"]] as const;
    mech.detail.segments.forEach((seg, i) => {
      const [gpm, s] = ours[i] ?? [0, "1"];
      const id = ID_IN[s] ?? 0;
      expect(Math.abs(hydronicFrictionFtPer100Ft("darcy", gpm, id * 25.4, 0.045, 120, 180) / seg.frictionFtPer100Ft - 1)).toBeLessThan(0.05);
      expect(seg.velocityFps).toBeCloseTo(fps(gpm, id), 1);
      // The same limits: 4 ft/s to 2 in., 6 above, 4 ft per 100 ft.
      expect(seg.velocityLimitFps).toBe(s === "2-1/2" ? 6 : 4);
      expect(seg.frictionLimitFtPer100Ft).toBe(4);
    });
  });

  it("assumes hot water for heating and cold for chilled water, and says so", () => {
    const heating = size(loop(PLANT, COILS), "supply");
    expect(heating.hydronic).toMatchObject({ frictionMethod: "darcy", frictionMethodFrom: "default", waterTempF: 180, waterTempFrom: "default" });
    expect(heating.findings).toContainEqual(expect.objectContaining({ code: "water_temp_assumed", severity: "warning" }));
    expect(proposed(heating)).toEqual({ "C-1-s1": "1", "C-2-s1": "1-1/4", "main-s1": "2-1/2" });
    const chilled = size(loop(PLANT, COILS, { service: "chilled_water" }), "return");
    expect(chilled.hydronic).toMatchObject({ waterTempF: 44 });
  });

  it("takes the project's method and limits, and a system's own over them", () => {
    let model = loop(PLANT, COILS);
    const settings = plumbingSettingsEntrySchema.parse({ type: "plumbing_settings", name: "Project", sizingMode: "check", hydronicSizing: { frictionMethod: "hazen_williams", maxFrictionFtPer100Ft: 8, velocityLimits: [{ maxNominalIn: 2, maxFps: 5 }, { maxNominalIn: 12, maxFps: 8 }] } });
    model = run(model, { type: "save_catalog_entry", entry: settings });
    const looser = size(model, "supply");
    expect(looser.hydronic).toMatchObject({ frictionMethod: "hazen_williams", frictionMethodFrom: "project", maxFrictionFtPer100Ft: 8, maxFrictionFrom: "project", velocityLimitFrom: "project" });
    // 50 gpm in 2 in. is 6.0 ft/100 ft and 4.8 ft/s, inside 8 and 5: left as drawn. 15 gpm fits 1-1/4" (4.6 ft, 3.2 ft/s).
    expect(proposed(looser)).toEqual({ "C-1-s1": "3/4", "C-2-s1": "1-1/4", "main-s1": "2" });
    model = run(model, { type: "set_system_design", systemId: "supply", design: { pipe: { frictionMethod: "darcy", waterTempF: 180, maxVelocityFps: 3 } } });
    const own = size(model, "supply");
    expect(own.hydronic).toMatchObject({ frictionMethod: "darcy", frictionMethodFrom: "system", velocityLimitFrom: "system" });
    expect(own.proposals.every((p) => p.velocityLimitFps === 3 && (p.velocityFps ?? 99) <= 3)).toBe(true);
  });

  it.each(["supply", "return"])("checks the resized %s with the same friction and temperature as sizing, even when the first project setting is saved", (systemId) => {
    const engine = new PipeHydraulicsEngine();
    const model = loop(PLANT, COILS);
    const edit = pipeSizeCommandFrom(size(model, systemId), true, "apply-darcy");
    if (!edit.ok) throw new Error(edit.message);
    const installed = run(model, edit.command);
    const first = engine.report(installed, systemId);
    expect(first).toMatchObject({ kind: "water", method: { friction: "darcy", waterTempF: 180 } });
    expect(engine.report(installed, systemId)).toBe(first);
    const branch = systemId + "-C-2-s1";
    if (first?.kind !== "water") throw new Error("Missing water report");
    expect(first.segments.find((seg) => seg.elementId === branch)?.frictionPsiPer100Ft).toBeCloseTo(size(installed, systemId).proposals.find((seg) => seg.segmentId === branch)?.frictionPsiPer100Ft ?? NaN, 2);
    const entry = plumbingSettingsEntrySchema.parse({ type: "plumbing_settings", name: "Project", sizingMode: "check", hydronicSizing: { frictionMethod: "hazen_williams" } });
    const changed = run(installed, { type: "save_catalog_entry", entry });
    const second = engine.report(changed, systemId);
    expect(second).toMatchObject({ kind: "water", method: { friction: "hazen_williams", waterTempF: 180 } });
    if (second?.kind !== "water") throw new Error("Missing water report");
    expect(second.segments.find((seg) => seg.elementId === branch)?.frictionPsiPer100Ft).toBeCloseTo(4.62 * 0.433, 2);
    expect(engine.report(method(changed, "darcy", 150), systemId)).toMatchObject({ method: { friction: "darcy", waterTempF: 150 } });
    const firm = new PipeHydraulicsEngine({ firm: { frictionMethod: "darcy", waterTempF: 110 } });
    expect(firm.report(changed, systemId)).toMatchObject({ method: { friction: "hazen_williams", waterTempF: 110 } });
    expect(engine.report(loop(PLANT, COILS, { service: "chilled_water" }), systemId)).toMatchObject({ method: { friction: "darcy", waterTempF: 44 } });
  });

  it("prints metric hydronic limits and product sizes without changing the flow calculation", () => {
    const original = loop(PLANT, COILS);
    const metric = run(original, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
    const spec = hydronicPipeSizingSpec(metric, { subjectId: asElementId("supply") });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.inputs.find((x) => x.key === "flow")).toMatchObject({ unit: "L/s", bind: { value: expect.closeTo(3.15451, 4) } });
    expect(spec.inputs.find((x) => x.key === "max_friction")).toMatchObject({ unit: "m/100 m", bind: { value: 4 } });
    expect(spec.inputs.find((x) => x.key === "pipes")?.basis).toContain("82.2 °C");
    expect(spec.inputs.find((x) => x.key === "undersized")?.basis).toContain("DN50 to DN65");
    expect(spec.citations[0]?.note).toContain("1.219 m/s");
    expect(proposed(size(metric, "supply"))).toEqual(proposed(size(original, "supply")));
  });

  it("refreshes a sizing-only sheet on edits to its runs, coil types, settings and new branches", () => {
    const sheet = run(loop(PLANT, COILS), { type: "create_sheet", sheetId: "sizes", number: "M-1", name: "Sizing", discipline: "mechanical" });
    const before = run(sheet, { type: "add_field_block", itemId: "block", sheetId: "sizes", at: { x: 20, y: 20 }, block: { template: "Sizing", subjectId: "supply", calc: { template: HYDRONIC_PIPE_SIZING_TEMPLATE_ID } } });
    const depends = sheetDependsOn(before, "sizes");
    const values = (model: ModelState) => {
      const spec = hydronicPipeSizingSpec(model, { subjectId: asElementId("supply") });
      if ("refused" in spec) throw new Error(spec.refused);
      const calc = evaluateCalcSheet(model, spec, { tables: { table: () => null }, limits: {} });
      if ("refused" in calc) throw new Error(calc.refused);
      return calc.values;
    };
    const edit = pipeSizeCommandFrom(size(before, "supply"), true, "apply");
    if (!edit.ok) throw new Error(edit.message);
    const resized = run(before, edit.command);
    expect(depends("supply-main-s1", resized.elements["supply-main-s1"])).toBe(true);
    expect(values(before)).toMatchObject({ flow: 50, passes: 0 });
    expect(values(resized)).toMatchObject({ flow: 50, passes: 1 });
    const other = loop(PLANT, COILS.map((coil) => coil.id === "C-2" ? { ...coil, gpm: 45 } : coil));
    const type = other.elements["type-C-2"];
    if (!type) throw new Error("Missing coil type");
    const changed = { ...resized, elements: { ...resized.elements, [type.id]: type } };
    expect(depends(type.id, type)).toBe(true);
    expect(depends("C-2", changed.elements["C-2"])).toBe(true);
    expect(values(changed)).toMatchObject({ flow: 80, passes: 0 });
    const engine = new PipeHydraulicsEngine();
    expect(engine.report(changed, "supply")).toMatchObject({ segments: expect.arrayContaining([expect.objectContaining({ elementId: "supply-C-2-s1", gpm: 45 })]) });
    expect(engine.report(resized, "supply")).toMatchObject({ segments: expect.arrayContaining([expect.objectContaining({ elementId: "supply-C-2-s1", gpm: 15 })]) });
    const entry = plumbingSettingsEntrySchema.parse({ type: "plumbing_settings", name: "Project", sizingMode: "check", hydronicSizing: { maxFrictionFtPer100Ft: 2 } });
    const project = run(before, { type: "save_catalog_entry", entry });
    const settings = Object.values(project.elements).find((el) => el.kind === "service_catalog" && el.entry.type === "plumbing_settings");
    if (!settings) throw new Error("Missing settings");
    expect(depends(settings.id, settings)).toBe(true);
    const joined = (system: string) => {
      const run = before.elements[system + "-main-s1"];
      if (run?.kind !== "run_segment") throw new Error("Missing main");
      const id = asElementId("new-branch");
      return depends(id, { ...run, id });
    };
    expect(joined("supply")).toBe(true);
    expect(joined("return")).toBe(false);
  });

  it("refuses a malformed project setting where it comes in", () => {
    expect(plumbingSettingsEntrySchema.safeParse({ type: "plumbing_settings", name: "Project", sizingMode: "check", hydronicSizing: { maxFrictionFtPer100Ft: -1 } }).success).toBe(false);
    expect(plumbingSettingsEntrySchema.safeParse({ type: "plumbing_settings", name: "Project", sizingMode: "check", hydronicSizing: { frictionMethod: "manning" } }).success).toBe(false);
    expect(plumbingSettingsEntrySchema.safeParse({ type: "plumbing_settings", name: "Project", sizingMode: "check", hydronicSizing: { velocityLimits: [] } }).success).toBe(false);
  });

  it("applies like any pipe sizing: one set_pipe_sizes edit that puts the drawn pipe at the proposed size", () => {
    const model = method(loop(PLANT, COILS), "darcy");
    const sizing = size(model, "supply");
    const edit = pipeSizeCommandFrom(sizing, true, "hydronic-apply");
    if (!edit.ok) throw new Error(edit.message);
    const after = run(model, edit.command);
    const resized = size(after, "supply");
    expect(resized.proposals.every((p) => p.change === "same")).toBe(true);
    expect(resized.findings.map((f) => f.code)).not.toContain("undersized_pipe");
  });

  it("sizes without a plumbing code for the calculation sheet, and names what isn't hydronic", () => {
    const model = method(loop(PLANT, COILS), "hazen_williams");
    const r = sizeHydronicSystem(model, "return");
    if (!r.ok) throw new Error(r.reason);
    expect(proposed(r.sizing)).toEqual({ "C-1-s1": "1", "C-2-s1": "1-1/2", "main-s1": "2-1/2" });
    expect(sizeHydronicSystem(model, "nope")).toEqual({ ok: false, reason: expect.stringMatching(/isn't a pipe system/) });
  });

  it("leaves a pipe unsized when a coil it serves has no flow", () => {
    const coils = COILS.map((c) => (c.id === "C-2" ? { ...c, gpm: undefined } : c));
    const sizing = size(loop(PLANT, coils), "supply");
    expect(sizing.proposals.map((p) => p.segmentId)).not.toContain("supply-C-2-s1");
  });
});
