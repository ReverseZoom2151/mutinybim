/**
 * @jest-environment node
 *
 * Severity floors by stage (#2387): a rule's stored `stages` raise its
 * findings when a check names that stage, never lower them; a project's
 * floors add to the firm's; a project floor below the firm's, or a project
 * turning off a rule the firm keeps a floor on, is refused in words; and a
 * check that names no stage reads exactly as before.
 */
import { DEFAULT_SETTINGS, planCommit, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import {
  ALL_RULES,
  DEFAULT_LINT_CONFIG,
  LintEngine,
  effectiveLintConfig,
  inspectLintRules,
  mergeStageFloors,
  planRuleSettings,
  readLintConfig,
  ruleSettingsEntryProblem,
  type LintConfig,
  type RuleDef,
} from "../src";

const FT = 304.8;
const RULE = "custom.level-height";

/** A stand-in rule: a warning for every level above 20 ft. */
const heightRule: RuleDef = {
  id: RULE,
  version: 1,
  pack: "custom_addon",
  severity: "warning",
  title: "Level above the height the project allows",
  scope: "element",
  kinds: ["level"],
  run: (ctx, el) => {
    if (el.kind !== "level" || el.elevationMm / FT <= 20) return;
    ctx.emit({ rule: RULE, severity: "warning", elementIds: [el.id], at: { level: el.name, x_ft: 0, y_ft: 0, z_ft: 0 }, message: `${el.name} is above 20 ft` });
  },
};
const RULES = [...ALL_RULES, heightRule];

class Model {
  head: ModelState = { modelId: "stage-floors", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  private readonly log: Changeset[] = [];
  private seq = 0;

  constructor() {
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    this.ok({ type: "create_level", levelId: "lvl-roof", name: "ROOF", elevationMm: 24.5 * FT });
  }

  ok(command: Command): void {
    this.seq += 1;
    const d = planCommit(this.head, this.log, { idempotencyKey: `stage-floors-${this.seq}-key`, baseRevision: this.head.revision, actor: { id: "user:reviewer", name: "Reviewer", kind: "human" }, command });
    if (!d.ok) throw new Error(`expected ${command.type} to commit: ${d.error.message}`);
    this.head = d.model;
    this.log.push(d.changeset);
  }

  /** Save a layer through the same planner the rules panel and `checks.configureRules` use. */
  set(layer: "Firm" | "Project", rules: Parameters<typeof planRuleSettings>[2]["rules"]): void {
    const plan = planRuleSettings(this.head, RULES, { layer, rules });
    if (!plan.ok) throw new Error(plan.problem);
    if (plan.entry) this.ok({ type: "save_catalog_entry", entry: plan.entry } as Command);
  }

  problem(layer: "Firm" | "Project", rules: Parameters<typeof planRuleSettings>[2]["rules"]): string | null {
    const plan = planRuleSettings(this.head, RULES, { layer, rules });
    return plan.ok ? null : plan.problem;
  }
}

function heights(model: ModelState, config: LintConfig = DEFAULT_LINT_CONFIG) {
  const engine = new LintEngine(RULES);
  engine.build(model, []);
  return engine.check({ config }).filter((f) => f.rule === RULE);
}
const at = (stage: "author" | "review" | "issue") => readLintConfig({ stage });

describe("severity floors by stage (#2387)", () => {
  it("raise a finding at the stage named, and say who raised it", () => {
    const m = new Model();
    m.set("Firm", { [RULE]: { stages: { review: "warning", issue: "error" } } });
    expect(heights(m.head, at("review"))).toEqual([expect.objectContaining({ severity: "warning" })]);
    expect(heights(m.head, at("review"))[0]?.severityFrom).toBeUndefined();
    expect(heights(m.head, at("issue"))).toEqual([expect.objectContaining({ severity: "error", severityFrom: "warning", setBy: ["firm"] })]);
  });

  it("leave a check that names no stage exactly as before", () => {
    const m = new Model();
    const before = heights(m.head);
    m.set("Firm", { [RULE]: { stages: { issue: "error" } } });
    expect(heights(m.head)).toEqual(before);
    expect(heights(m.head, at("author"))).toEqual(before);
  });

  it("only raise: a floor below the rule's severity changes nothing", () => {
    const m = new Model();
    m.set("Firm", { [RULE]: { severity: "error", stages: { author: "info", issue: "warning" } } });
    expect(heights(m.head, at("author"))).toEqual([expect.objectContaining({ severity: "error" })]);
    expect(heights(m.head, at("issue"))).toEqual([expect.objectContaining({ severity: "error" })]);
  });

  it("add up across layers: the project can raise the firm's floor and add one of its own", () => {
    const m = new Model();
    m.set("Firm", { [RULE]: { stages: { issue: "warning" } } });
    m.set("Project", { [RULE]: { stages: { review: "error", issue: "error" } } });
    expect(heights(m.head, at("review"))).toEqual([expect.objectContaining({ severity: "error", setBy: ["project"] })]);
    expect(heights(m.head, at("issue"))).toEqual([expect.objectContaining({ severity: "error" })]);
    const entry = inspectLintRules(RULES, effectiveLintConfig(m.head, at("issue"))).find((e) => e.id === RULE);
    expect(entry).toMatchObject({ severity: "error", defaultSeverity: "warning", stages: { issue: "error", review: "error" }, stageFloor: "error" });
  });

  it("refuse, in words, a project floor below the firm's", () => {
    const m = new Model();
    m.set("Firm", { [RULE]: { stages: { review: "warning", issue: "error" } } });
    expect(m.problem("Project", { [RULE]: { stages: { issue: "warning" } } })).toBe(`the firm's floor for ${RULE} at issue is "error"; a project can raise it but not lower it to "warning"`);
    // The same refusal holds for a whole record saved at once.
    expect(ruleSettingsEntryProblem(m.head, RULES, { type: "lint_settings", name: "Project", rules: { [RULE]: { stages: { review: "info" } } } })).toMatch(/at review is "warning"; a project can raise it but not lower it to "info"/);
    // Equal or higher is fine.
    expect(m.problem("Project", { [RULE]: { stages: { review: "warning", issue: "error" } } })).toBeNull();
  });

  it("refuse a project turning off a rule the firm keeps a floor on", () => {
    const m = new Model();
    m.set("Firm", { [RULE]: { stages: { issue: "error" } } });
    expect(m.problem("Project", { [RULE]: { enabled: false } })).toBe(`the firm keeps a severity floor on ${RULE} (issue: error); a project can't turn it off`);
    // The firm itself may still change or remove its floor.
    m.set("Firm", { [RULE]: { stages: null } });
    expect(m.problem("Project", { [RULE]: { enabled: false } })).toBeNull();
  });

  it("refuse a stage or a floor that doesn't exist, naming what does", () => {
    const m = new Model();
    expect(m.problem("Firm", { [RULE]: { stages: { permit: "error" } as never } })).toBe(`${RULE} has no stage "permit" (use author, review, issue)`);
    expect(m.problem("Firm", { [RULE]: { stages: { issue: "fatal" } as never } })).toMatch(/floor at issue is "error", "warning", "info" or null; "fatal" was given/);
    expect(() => readLintConfig({ stage: "permit" })).toThrow(/Lint settings aren't readable \(stage/);
  });

  it("are removed one stage at a time with null", () => {
    const m = new Model();
    m.set("Firm", { [RULE]: { stages: { review: "warning", issue: "error" } } });
    m.set("Firm", { [RULE]: { stages: { review: null } } });
    expect(heights(m.head, at("issue"))).toEqual([expect.objectContaining({ severity: "error" })]);
    const entry = inspectLintRules(RULES, effectiveLintConfig(m.head, DEFAULT_LINT_CONFIG)).find((e) => e.id === RULE);
    expect(entry?.stages).toEqual({ issue: "error" });
  });

  it("merge stage by stage, the stricter kept", () => {
    expect(mergeStageFloors({ review: "error", issue: "warning" }, { issue: "error", author: "info" })).toEqual({ author: "info", review: "error", issue: "error" });
    expect(mergeStageFloors({ issue: "error" }, { issue: "info" })).toEqual({ issue: "error" });
    expect(mergeStageFloors(undefined, { issue: "info" })).toEqual({ issue: "info" });
  });
});
