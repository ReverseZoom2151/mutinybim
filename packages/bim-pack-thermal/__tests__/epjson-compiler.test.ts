// SPDX-License-Identifier: Apache-2.0

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { canonicalJson } from "@permitzip/bim-kernel";
import { DEFAULT_WINDOW_SHGC, DEFAULT_WINDOW_U_SI, compileModelToEpJson, validateEpJsonDocument } from "../src";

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

  it("reports evidence for defaulted and omitted openings without changing compiled geometry", () => {
    const model = createShowcaseDemoModel("envelope-opening-notes");
    const a = compileModelToEpJson(model);
    const notes = a.warnings.filter((w) => w.startsWith("EnergyPlus opening evidence"));
    expect(notes).toEqual(expect.arrayContaining([
      expect.stringMatching(/used the default door U-factor.*d-102/),
      expect.stringMatching(/were not emitted on Adiabatic surfaces.*d-dh-106/),
      expect.stringMatching(/6 opening instance.*used the default window U-factor.*win-dh-lobby-w/),
      expect.stringMatching(/6 opening instance.*used the default window SHGC.*win-dh-lobby-w/),
    ]));
    expect(notes.every((n) => !n.includes("win-102,"))).toBe(true);
    expect([...a.subSurfaceConstructionNames].some(([key, value]) => key.endsWith(":win-102") && value === "Const_Window_U1_98_S0_34")).toBe(true);

    const w = model.elements["win-dh-lobby-w"];
    if (w?.kind !== "opening") throw new Error("Missing Showcase window");
    const sameValuesAuthored = {
      ...model,
      elements: { ...model.elements, [w.id]: { ...w, values: { ...w.values,
        "architecture.thermal_transmittance": DEFAULT_WINDOW_U_SI,
        "architecture.shgc": DEFAULT_WINDOW_SHGC,
      } } },
    };
    const b = compileModelToEpJson(sameValuesAuthored);
    expect(b.jsonText).toBe(a.jsonText);
    expect(b.warnings.filter((note) => /used the default window/.test(note))).toEqual([
      expect.stringMatching(/5 opening instance.*used the default window U-factor/),
      expect.stringMatching(/5 opening instance.*used the default window SHGC/),
    ]);
    expect(b.warnings.some((note) => note.includes("win-dh-lobby-w"))).toBe(false);
  });
});
