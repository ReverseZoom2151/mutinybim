/**
 * @jest-environment node
 *
 * `ctx.calc` refuses a key it doesn't take (idea bank #36, the electrical
 * lane's E-01). Before, `ctx.calc({ calc, inputs, code: "CEC" })` dropped
 * `code` without a word and ran the calc under the NEC.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, runScript, sliceModel, type ScriptCalcRequest, type ScriptDefinition } from "../src";

installFirstPartyAddOns();

const FEEDER = { circuit: "feeder", system: "3ph_4w", voltage_v: 480, continuous_load_a: 100, length_ft: 250 };
const empty: ModelState = { modelId: "unknown-code", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const execute = (script: ScriptDefinition) => runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

function sizeFeeder(request: Record<string, unknown>): ScriptDefinition {
  return defineScript({
    kind: "check",
    reads: {},
    parameters: {},
    run(ctx) {
      const r = ctx.calc({ calc: "nec.size_circuit", inputs: FEEDER, ...request } as ScriptCalcRequest);
      ctx.report("Run", { ok: r.ok, code: r.ok ? r.run.code : null });
    },
  });
}

describe("ctx.calc refuses a key it doesn't take", () => {
  it("refuses code: \"CEC\" in words, naming the keys it takes", async () => {
    await expect(execute(sizeFeeder({ state: "VA", code: "CEC" }))).rejects.toThrow(/ctx\.calc doesn't take "code"; it takes calc, inputs, necEdition.*there is no CEC pack/);
  });

  it("still runs a request with only the keys it takes", async () => {
    const out = await execute(sizeFeeder({ state: "VA", editions: { nec: "2023" } }));
    expect(JSON.stringify(out)).toContain('"family":"nec"');
  });
});
