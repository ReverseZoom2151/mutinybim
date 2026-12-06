/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { parts, units } from "@permitzip/bim-script";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

const encode = (s: string) => new TextEncoder().encode(s);
const nativeHash = (bytes: Uint8Array) => `sha384:${createHash("sha384").update(bytes).digest("hex")}`;
const level = "roof-level", roof = "native-roof", beam = "native-beam", part = "unit-on-roof";
const beamStart = { x: 0, y: 1200 }, beamEnd = { x: 5000, y: 1200 };

function send(model: ModelState, cmd: Command) {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function syntheticRoof(): ModelState {
  installFirstPartyAddOns();
  let model: ModelState = { modelId: "synthetic-roof-loads", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  model = send(model, { type: "create_level", levelId: level, name: "Roof", elevationMm: 10_000 });
  model = send(model, { type: "create_element", kind: "architecture.roof", elementId: roof, levelId: level,
    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }] },
    size: { thicknessMm: 200 }, values: { "architecture.roof_form": "flat" } });
  model = send(model, { type: "create_element", kind: "beam", elementId: beam, levelId: level,
    placement: { kind: "line", start: beamStart, end: beamEnd } });
  model = send(model, { type: "set_element_placement", elementId: beam,
    placement: { kind: "line", levelId: level, start: beamStart, end: beamEnd, startOffsetMm: 0, endOffsetMm: 500, lateral: "center", vertical: "top" } });
  const equipment = parts.part("Coordination unit", { category: "mechanical_equipment", type: "Synthetic" });
  equipment.box({ length: units.mm(750), width: units.mm(600), height: units.mm(700) });
  return send(model, { type: "place_part", partId: part, typeId: "synthetic-load-unit", partType: equipment.build(), levelId: level,
    position: { x: 2500, y: 1200 }, offsetMm: 250, mark: "Synthetic unit", host: { kind: "element", elementId: beam, stationMm: 2500 } });
}

const supports = [{ id: "A", beamId: beam, stationMm: 2500 }, { id: "B", beamId: beam, stationMm: 3000 }];
const scope = { schema: "roof-load-interface-selection/v1", modelId: "synthetic-roof-loads", roofId: roof,
  rows: [{ partId: part, loadCases: ["operating", "maintenance", "uplift"], supports }] };
const zero = { value: 0, unit: "N" };
const basis = { partId: part, axes: "model_xyz", supportIds: ["A", "B"], fx: zero, fy: zero };
const uplift = { ...basis, id: "UL-1", case: "uplift", fz: { value: 700, unit: "N" } };
const loads = { schema: "roof-load-source/v1", rows: [
  { ...basis, id: "OP-1", case: "operating", fz: { value: -2.5, unit: "kN" } },
  { ...basis, id: "MA-1", case: "maintenance", fz: { value: -1, unit: "kN" } }, uplift,
] };

async function run(model: ModelState, options: { rows?: unknown; selection?: typeof scope; pin?: string; receipt?: string } = {}) {
  const source = encode(JSON.stringify(options.rows ?? loads));
  const selection = encode(JSON.stringify({ ...(options.selection ?? scope), sourceDigest: options.pin ?? nativeHash(source) }));
  const disk = new Map([["saved.json", encode(modelFileText(model))], ["scope.json", selection], ["loads.json", source]]);
  let out = "", err = "";
  const reads: string[] = [];
  const code = await runMutiny(["roof-load-interface", "saved.json", "--selection", "scope.json", "--source", "loads.json",
    ...(options.receipt ? ["--receipt", options.receipt] : []), "--json"], {
    repoRoot: ".", readFile: async () => { throw new Error("Unscoped file read"); },
    readFileIfExists: async (name) => { reads.push(name); return disk.get(name) ?? null; },
    writeFile: async () => { throw new Error("Roof evidence never writes files"); },
    stdout: (s) => { out += s; }, stderr: (s) => { err += s; },
  });
  return { code, report: out ? JSON.parse(out) : null, err, reads };
}

it("keeps exact roof equipment, beam geometry and independent load cases in a reference-only receipt", async () => {
  const native = syntheticRoof();
  const result = await run(native);
  expect(result).toMatchObject({ code: 0, report: { purpose: "reference_only_no_structural_approval", unresolved: false, standing: "not_replayed",
    rows: [{ partId: part, location: { levelId: level, pointMm: { x: 2500, y: 1200 }, offsetAboveLevelMm: 250 }, supportStations: [
      { id: "A", pointMm: { x: 2500, y: 1200, z: 10250 }, isAuthoredHost: true },
      { id: "B", pointMm: { x: 3000, y: 1200, z: 10300 }, isAuthoredHost: false },
    ], cases: [{ kind: "operating", forceN: { x: 0, y: 0, z: -2500 } }, { kind: "maintenance", forceN: { z: -1000 } }, { kind: "uplift", forceN: { z: 700 } }], issues: [] }] } });
  expect(result.reads).toEqual(["saved.json", "scope.json", "loads.json"]);
  const receipt = result.report.basisDigest;
  expect(receipt).toMatch(/^sha512:[0-9a-f]{128}$/);
  expect(await run(native, { receipt })).toMatchObject({ code: 0, report: { standing: "matches_review" } });
  const moved = send(native, { type: "move_elements", ids: [part], delta: { x: 100, y: 0 } });
  expect(await run(moved, { receipt })).toMatchObject({ code: 1, report: { standing: "review_stale" } });
  const revised = { ...loads, rows: [loads.rows[0]!, loads.rows[1]!, { ...uplift, fz: { value: 710, unit: "N" } }] };
  expect(await run(native, { rows: revised, receipt, pin: result.report.sourceDigest })).toMatchObject({ code: 1, report: null, err: "The supplied load source bytes differ from the retained pin." });
  expect(await run(native, { rows: revised, receipt })).toMatchObject({ code: 1, report: { standing: "review_stale" } });
});

it("withholds missing cases, a wrong unit/axis, and support scope substitution even with the same equipment", async () => {
  const result = await run(syntheticRoof(), {
    selection: { ...scope, rows: [{ ...scope.rows[0]!, supports: [supports[0]!, { ...supports[1]!, stationMm: 6000 }] }] },
    rows: { ...loads, rows: [{ ...loads.rows[0]!, axes: "supplier-axes", supportIds: ["B", "other"], fz: { value: 1000, unit: "mm" } }, uplift] },
  });
  expect(result).toMatchObject({ code: 1, report: { unresolved: true, rows: [{ issues: ["support_station_not_read:B"],
    supportStations: [{ pointMm: { x: 2500 } }, { pointMm: null }], cases: [
      { forceN: null, problems: ["unsupported_load_axes", "source_support_scope_mismatch", "missing_or_wrong_force_unit"] },
      { forceN: null, problems: ["missing_load_case"] }, { forceN: { z: 700 }, problems: [] },
    ] }] } });
});
