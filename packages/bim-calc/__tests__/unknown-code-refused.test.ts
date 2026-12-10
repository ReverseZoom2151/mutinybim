/**
 * @jest-environment node
 *
 * A code MutinyBIM doesn't hold is refused, not dropped (idea bank #36, the
 * electrical lane's E-01: the pack is NEC-only and silently dropped an
 * unknown code). Before: `editions: { cec: "2021" }` ran the calc under the
 * place's NEC, and a project recorded under the Canadian Electrical Code
 * "CSA C22.1:21" (no four-digit year) ran under the state's NEC, or under
 * NEC 2023 when recorded as "CEC 2023".
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinCalcRegistry } from "../src";

installFirstPartyAddOns();
const registry = builtinCalcRegistry();
const FEEDER = { circuit: "feeder", system: "3ph_4w", voltage_v: 480, continuous_load_a: 100, length_ft: 250 };

describe("an unknown code is refused, not dropped", () => {
  it("refuses an edition asked for a code family that isn't installed", () => {
    const r = registry.run({ calc: "nec.size_circuit", inputs: FEEDER, state: "VA", editions: { cec: "2021" } });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.reason).toContain('No code pack "cec" is installed');
    expect(r.reason).toContain("nec");
    expect(registry.resolvesCode("nec.size_circuit", { state: "VA", editions: { cec: "2021" } })).toBe(false);
  });

  it("refuses a project whose electrical code of record is the Canadian Electrical Code", () => {
    const csa = registry.run({ calc: "nec.size_circuit", inputs: FEEDER, state: "VA", projectAdoption: { codeName: "CSA C22.1", edition: "C22.1:21", status: "confirmed" } });
    expect(csa.ok).toBe(false);
    if (!csa.ok) expect(csa.reason).toContain("Canadian Electrical Code");
    const cec = registry.run({ calc: "nec.size_circuit", inputs: FEEDER, jurisdiction: { country: "CA", subdivision: "CA-ON" }, projectAdoption: { codeName: "CEC", edition: "2023", status: "confirmed" } });
    expect(cec.ok).toBe(false);
    if (!cec.ok) expect(cec.reason).toContain("no CEC pack");
  });

  it("still runs the NEC: an installed family, an explicit NEC edition, and California's CEC", () => {
    expect(registry.run({ calc: "nec.size_circuit", inputs: FEEDER, editions: { nec: "2023", ipc: "2021" } }).ok).toBe(true);
    expect(registry.run({ calc: "nec.size_circuit", inputs: FEEDER, necEdition: "2023", projectAdoption: { codeName: "CSA C22.1", edition: "C22.1:21", status: "confirmed" } }).ok).toBe(true);
    const california = registry.run({ calc: "nec.size_circuit", inputs: FEEDER, jurisdiction: { country: "US", subdivision: "US-CA" }, projectAdoption: { codeName: "California Electrical Code (CEC)", edition: "2023 NEC", status: "confirmed" } });
    expect(california.ok).toBe(true);
  });
});
