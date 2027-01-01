/**
 * @jest-environment node
 *
 * The Showcase firm's severity floors by stage (#2387): its "Firm" lint_settings
 * record makes a view that draws nothing a warning at review and an error at
 * issue. A check that names no stage is unchanged, and sheet G-027 prints the
 * floors the record holds.
 */
import { LINT_SETTINGS_FIRM_ID, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine, type LintConfig } from "@permitzip/bim-lint";
import { SHOWCASE_FIRM_RULE_SETTINGS, createShowcaseDemoModel } from "../src/seed/showcase";

const RULE = "view-shows-nothing";

function severities(model: ModelState, stage?: LintConfig["stage"]): string[] {
  return withModelStatePacks(model, () => {
    const engine = new LintEngine();
    engine.build(model, []);
    const config: LintConfig = { ...DEFAULT_LINT_CONFIG, ruleset: "documents", ...(stage ? { stage } : {}) };
    return [...new Set(engine.check({ config }).filter((f) => f.rule === RULE).map((f) => f.severity))].sort();
  });
}

describe("Showcase: the firm's floors by stage (#2387)", () => {
  const model = createShowcaseDemoModel();

  it("keeps the firm's floors as the Firm record", () => {
    expect(model.elements[LINT_SETTINGS_FIRM_ID]).toMatchObject({ kind: "service_catalog", entry: { type: "lint_settings", name: "Firm", rules: SHOWCASE_FIRM_RULE_SETTINGS } });
  });

  it("leaves empty views a warning with no stage, at author and at review, and makes them an error at issue", () => {
    expect(severities(model)).toEqual(["warning"]);
    expect(severities(model, "author")).toEqual(["warning"]);
    expect(severities(model, "review")).toEqual(["warning"]);
    expect(severities(model, "issue")).toEqual(["error"]);
  });

  it("raises nothing at issue once the firm's record is gone (control)", () => {
    const { [LINT_SETTINGS_FIRM_ID]: _firm, ...elements } = model.elements;
    expect(severities({ ...model, elements }, "issue")).toEqual(["warning"]);
  });

  it("prints the floors on G-027", () => {
    const text = JSON.stringify(model.elements["note-g027-rules"]);
    expect(text).toContain("THE FIRM'S FLOORS BY STAGE");
    expect(text).toContain("view-shows-nothing: review warning, issue error");
    expect(text).toContain("stage-rule-settings");
  });
});
