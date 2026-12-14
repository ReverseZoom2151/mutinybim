/**
 * @jest-environment node
 *
 * The runnable reference for a detailing check (#877 review): examples/opt-in/showcase-check.ts, run as a script on a
 * model that pins Openings and this add-on, adds the add-on's Showcase doors and reports each faulty door's egress
 * finding, and nothing on the near misses. All values are made up.
 */
import { PackSet } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { runScript, sliceModel, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { addOnPack as OPENINGS } from "bim-pack-openings";
import { RULE_IDS, addOnPack } from "../src";

describe("examples/opt-in/showcase-check.ts on a model that pins the Door detailer", () => {
  it("reads a verified moving leaf and a fixed leaf on DD-305", async () => {
    const { default: script } = (await import("../../bim-script/examples/opt-in/door-detailer-finding-replay")) as { default: ScriptDefinition };
    const model = createShowcaseDemoModel("dd-replay", { optIn: [OPENINGS, addOnPack] });
    expect(model.elements["dd-replay-sheet"]).toMatchObject({ number: "DD-305" });
    const packs = PackSet.create([OPENINGS, addOnPack]);
    const out = (await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:dd-replay", packs } as never)) as ScriptOutput;
    expect(out.report?.[0]?.value).toMatchObject({ mark: "DD-3", right: true, width: 900, height: 2100, frames: [
      { open: false, action: null }, { open: true, action: "InsideOpen", state: { forcedAlarm: true } },
    ] });
    expect(out.report?.[1]?.value).toMatchObject({ mark: "DD-1", frames: [
      { open: false }, { open: false }, { open: false },
    ] });
  }, 120_000);

  it("reports both precomputed verdicts and a runtime control on DD-378", async () => {
    const { default: script } = (await import("../../bim-script/examples/opt-in/door-detailer-verdict-source")) as { default: ScriptDefinition };
    const model = createShowcaseDemoModel("dd-sources", { optIn: [OPENINGS, addOnPack] });
    expect(model.elements["dd-verdict-sheet"]).toMatchObject({ number: "DD-378" });
    const packs = PackSet.create([OPENINGS, addOnPack]);
    const out = (await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:dd-sources", packs } as never)) as ScriptOutput;
    expect(out.report?.map(r => r.value)).toMatchObject([
      { setId: "dd-hw-6", source: "precomputed", violations: ["FireRelease"] },
      { setId: "dd-hw-7", source: "precomputed", states: 35184, violations: [] },
      { setId: "dd-hw-1", source: "runtime", violations: ["AuthorizedRelease"] },
    ]);
  }, 120_000);

  it("reports all counterexamples on a checked door and an empty list on the clean control", async () => {
    const { default: script } = (await import("../../bim-script/examples/opt-in/door-detailer-counterexamples")) as { default: ScriptDefinition };
    const model = createShowcaseDemoModel("dd-read", { optIn: [OPENINGS, addOnPack] });
    expect(JSON.stringify(model.elements["dd-steps"])).toContain("0.5 s passes 30 times");
    const packs = PackSet.create([OPENINGS, addOnPack]);
    const out = (await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:dd-read", packs } as never)) as ScriptOutput;
    expect(out.report?.[0]?.value).toMatchObject({ s: "checked", setId: "dd-hw-1", violations: [{ property: "AuthorizedRelease", steps: 2, sequence: "in 2 steps: outside plate, controller releases strike" }] });
    expect(out.report?.[1]?.value).toMatchObject({ s: "checked", setId: "dd-hw-2", violations: [] });
    expect(out.report?.[2]?.value).toMatchObject({ setId: "dd-hw-8", timing: { egressDelayTicks: 60, approvedEgressDelaySeconds: 15 }, violations: [{ property: "ReleaseByDeadline", steps: 31, sequence: "in 31 steps: exit device pushed, 0.5 s passes 30 times" }] });
    expect(out.report?.[3]?.value).toMatchObject({ setId: "dd-hw-9", timing: { egressDelayTicks: 60, approvedEgressDelaySeconds: 30 }, violations: [] });
  }, 120_000);

  it("adds the Showcase doors and reports exactly the five faulty doors' egress findings", async () => {
    const { default: script } = (await import("../../bim-script/examples/opt-in/showcase-check")) as { default: ScriptDefinition };
    const model = createShowcaseDemoModel("dd-example", { optIn: [OPENINGS, addOnPack] });
    const packs = PackSet.create([OPENINGS, addOnPack]);
    const out = (await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:dd-example", packs } as never)) as ScriptOutput;
    const findings = ((out.report ?? []).find((r) => r.label === "Findings on the added Showcase")?.value ?? []) as { rule: string; message: string }[];
    expect(findings.filter((f) => f.rule === RULE_IDS.egressModel).map((f) => f.message.split(" ")[0]).sort()).toEqual(["DD-1", "DD-3", "DD-4", "DD-6", "DD-8"]);
  }, 120_000);
});
