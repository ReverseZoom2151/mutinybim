// SPDX-License-Identifier: Apache-2.0

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asElementId, canonicalJson } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { THERMAL_PACK, compileModelToEpJson, validateEpJsonDocument } from "../src";

beforeAll(() => {
  installFirstPartyAddOns();
});

describe("@permitzip/bim-pack-thermal epJSON 26.1 compiler (#306)", () => {
  it("compiles Showcase deterministically (byte-for-byte identical) and passes structural epJSON validation", () => {
    const model = createShowcaseDemoModel("showcase-epjson");
    const a = compileModelToEpJson(model);
    const b = compileModelToEpJson(model);

    expect(canonicalJson(a.epJson)).toBe(canonicalJson(b.epJson));
    expect(a.digest).toBe(b.digest);

    expect(a.counts.zones).toBeGreaterThanOrEqual(7);
    expect(a.counts.surfaces).toBeGreaterThanOrEqual(40);
    expect(a.counts.fenestrations).toBeGreaterThanOrEqual(10);
    expect(a.counts.designDays).toBe(3);

    const validation = validateEpJsonDocument(a.epJson);
    expect(validation.errors).toEqual([]);
    expect(validation.ok).toBe(true);

    // Must preserve both RTU dry-bulb & DOAS peak-enthalpy design days + site barometric pressure
    const dds = Object.keys((a.epJson as Record<string, Record<string, unknown>>)["SizingPeriod:DesignDay"] ?? {});
    expect(dds.length).toBe(3);
  });

  it("writes zone ideal loads but no physical HVAC loops or coils, without attributing the result to saved topology", () => {
    const model = createShowcaseDemoModel("ideal-load-export-coverage");
    const result = compileModelToEpJson(model);
    expect(result.hvacCoverage.emitted).toEqual({ idealZoneUnits: 19, airLoops: 0, plantLoops: 0, coils: 0 });
    expect(result.hvacCoverage.nativeSystems).toEqual(expect.arrayContaining([
      { systemId: "sys-sa", systemKind: "supply_air", domain: "duct", segments: 11, fittings: 6 },
      { systemId: "show-hall-supply", systemKind: "chilled_water_supply", domain: "pipe", segments: 10, fittings: 7 },
      { systemId: "show-hall-return", systemKind: "chilled_water_return", domain: "pipe", segments: 10, fittings: 7 },
    ]));
    expect(result.hvacCoverage.nativeSystems.map(({ systemId }) => systemId)).not.toContain("show-hall-tray");
    expect(result.hvacCoverage.nativeAssignments).toEqual([
      { zoneId: "zone-thermal-rtu1", equipmentId: "rtu-1", spaceIds: ["sp-102", "sp-103", "sp-104", "sp-105"] },
      { zoneId: "zone-vent-rtu1", equipmentId: "rtu-1", spaceIds: ["sp-201", "sp-202", "sp-203"] },
    ]);
    const { bytes, row } = withPackSet(PackSet.create([THERMAL_PACK]), () => exportTo("thermal.epjson", {
      model, scope: { kind: "model" }, project: { id: model.modelId, name: "Synthetic Campus" }, timeStamp: "2026-12-06T00:00:00Z",
    }));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    expect(Object.keys(parsed["ZoneHVAC:IdealLoadsAirSystem"])).toHaveLength(19);
    expect(Object.keys(parsed).some((kind) => /^(?:Coil:|AirLoopHVAC|PlantLoop)/.test(kind))).toBe(false);
    expect(row.digest).toBe(result.digest);
    expect(row.counts).toMatchObject({ idealLoadUnits: 19, airLoops: 0, plantLoops: 0, coils: 0, untranslatedMechanicalSystems: 7 });
    expect(row.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/7 native mechanical systems.*not translated/)]));

    // A changed native mechanical route set changes the coverage, not the written simulation input.
    const noChilledWater = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([, e]) =>
      !(e.kind === "mep_system" && e.id.startsWith("show-hall-") && e.domain === "pipe") &&
      !((e.kind === "run_segment" || e.kind === "run_fitting") && ["show-hall-supply", "show-hall-return"].includes(e.systemId)),
    )) };
    const control = compileModelToEpJson(noChilledWater);
    expect(control.jsonText).toBe(result.jsonText);
    expect(control.hvacCoverage.nativeSystems.map((entry) => entry.systemId)).not.toContain("show-hall-supply");
    expect(control.hvacCoverage.nativeSystems).toHaveLength(5);
  });

  it("keeps an upper-level export's coverage limited to placed routes and compiled zone members", () => {
    const model = createShowcaseDemoModel("ideal-load-level-export-coverage");
    const result = compileModelToEpJson(model, { levelId: asElementId("L2") });
    expect(result.hvacCoverage.scope).toEqual({ kind: "level", levelId: "L2" });
    expect(result.hvacCoverage.emitted.idealZoneUnits).toBe(4);
    expect(result.hvacCoverage.nativeAssignments).toEqual([
      { zoneId: "zone-vent-rtu1", equipmentId: "rtu-1", spaceIds: ["sp-201", "sp-202", "sp-203"] },
    ]);
    expect(result.hvacCoverage.nativeSystems).toEqual([
      { systemId: "sys-ea", systemKind: "exhaust_air", domain: "duct", segments: 7, fittings: 5 },
    ]);
    expect(result.hvacCoverage.sourceIds).not.toContain("show-hall-supply-s1");
  });
});
