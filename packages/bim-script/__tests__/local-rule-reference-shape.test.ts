/**
 * @jest-environment node
 *
 * `bim_script_reference({ command: "add_local_rule" })` answered only
 * `fields: ["rule: object"]` (MutinyBench #220 v3.3, CS-01): nothing said a
 * rule needs a citation object, reads, produces or `verification.status`, so
 * the agents guessed and were refused one field at a time. The reference now
 * gives the rule's whole shape, and a rule written from it is stored.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { commandFields, defineScript, runScript, sliceModel } from "../src";

installFirstPartyAddOns();

const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

describe("the reference shows a local rule's whole shape", () => {
  it.each(["add_local_rule", "edit_local_rule"])("%s: the rule field names every field a rule needs, nested ones by their parts", (type) => {
    const rule = commandFields(type)?.fields.find((f) => f.startsWith("rule:")) ?? "";
    for (const part of ["ruleId: string", "title: string", "summary: string", "discipline: string", "citation: { instrument: string; edition: string; section: string }", "reads: string[]", "produces: { key: string; anchor:", "unit: string; compare:", "verification: { status:", '"proposed"']) {
      expect(rule).toContain(part);
    }
  });

  it("a rule written from the shape is stored by a script", async () => {
    const model: ModelState = { modelId: "local-rule-shape", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const script = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        ctx.edit({
          type: "add_local_rule",
          rule: {
            ruleId: "firm.door-width",
            title: "Door width",
            summary: "Our rooms get a door at least 36 in wide.",
            discipline: "architecture",
            citation: { instrument: "Firm practice", edition: "2026", section: "4.2" },
            reads: [],
            produces: [{ key: "firm.door_width", anchor: "space", value: "36", unit: "in", compare: "at_least" }],
            verification: { status: "proposed" },
          },
        });
      },
    });
    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:local-rule-shape" });
    expect(out.kind).toBe("edits");
  });
});
