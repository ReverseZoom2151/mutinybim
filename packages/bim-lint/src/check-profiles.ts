// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import { z } from "zod";
import { LintEngine } from "./engine";
import { activeLintRules } from "./rules";
import { inspectLintRules, type ExtensibleRuleConfig, type RuleDef, type RuleOverride, type RuleOverrideMap } from "./rules/registry";
import { readLintConfig, type Finding, type Ruleset, type Severity } from "./types";

export const CHECK_PROFILE_STAGES = ["author", "review", "issue"] as const;
export type CheckProfileStage = (typeof CHECK_PROFILE_STAGES)[number];
const severityRank = { info: 0, warning: 1, error: 2 } satisfies Record<Severity, number>;
const stageRuleset = { author: "coordination", review: "default", issue: "issue" } satisfies Record<CheckProfileStage, Ruleset>;
const id = z.string().regex(/^[a-z][a-z0-9._-]{0,119}$/);
const requirement = z.strictObject({
  rule: id,
  version: z.number().safe().int().positive(),
  severityFloor: z.enum(["info", "warning", "error"]),
  requireAvailable: z.literal(true).optional(),
});
const entries = z.array(requirement).max(64).refine((rows) => new Set(rows.map(({ rule }) => rule)).size === rows.length, "A stage cannot repeat a rule.");
const profile = z.strictObject({
  schema: z.literal("mutiny.check-profile/v1"),
  id,
  revision: z.number().safe().int().positive(),
  layer: z.enum(["firm", "project"]),
  stages: z.strictObject({ author: entries.optional(), review: entries.optional(), issue: entries.optional() }),
});
export type CheckProfile = z.output<typeof profile>;

/** File content is declarative. It can enable rules and increase a severity floor, never disable or alter rule logic. */
export function parseCheckProfile(input: unknown): CheckProfile {
  const validated = profile.safeParse(input);
  if (!validated.success) {
    const first = validated.error.issues[0];
    throw new Error("Invalid check profile (" + (first?.path.join(".") || "profile") + "): " + (first?.message ?? "invalid value"));
  }
  return validated.data;
}

function maxSeverity(a: Severity, b: Severity): Severity { return severityRank[a] >= severityRank[b] ? a : b; }

function compile(stage: CheckProfileStage, profiles: readonly CheckProfile[], catalog: readonly RuleDef[]) {
  const byId = new Map(catalog.map((rule) => [rule.id, rule]));
  const ruleset = stageRuleset[stage];
  const base = readLintConfig({ ruleset, include_linked: false });
  const stageIndex = CHECK_PROFILE_STAGES.indexOf(stage);
  if (stageIndex < 0) throw new Error("Unknown profile stage.");
  const layered = new Map<string, { severity: Severity; requireAvailable: boolean; sources: { id: string; layer: string; stage: string }[] }>();
  const layers = new Set<string>();
  for (const raw of profiles) {
    const parsed = parseCheckProfile(raw);
    if (layers.has(parsed.layer)) throw new Error("Supply at most one check profile for each firm or project layer.");
    layers.add(parsed.layer);
    for (const [index, when] of CHECK_PROFILE_STAGES.entries()) {
      for (const row of parsed.stages[when] ?? []) {
        const rule = byId.get(row.rule);
        if (!rule || row.version !== rule.version) throw new Error("Rule " + row.rule + " version " + row.version + " is not available in this runtime.");
        if (rule.scope === "edit") throw new Error("Rule " + row.rule + " needs before-and-after evidence and cannot run as a saved-model check.");
        if (index > stageIndex) continue;
        const previous = layered.get(row.rule);
        layered.set(row.rule, {
          severity: maxSeverity(previous?.severity ?? rule.severity, row.severityFloor),
          requireAvailable: previous?.requireAvailable === true || row.requireAvailable === true,
          sources: [...(previous?.sources ?? []), { id: parsed.id, layer: parsed.layer, stage: when }],
        });
      }
    }
  }
  const override: RuleOverrideMap = Object.fromEntries([...layered.keys()].map((rule): [string, RuleOverride] => [rule, { enabled: true }]));
  const config = { ...base, rule_overrides: override } satisfies ExtensibleRuleConfig & typeof base;
  return { ruleset, config, layered };
}

/** A read-only profile evaluation over a saved native model, without linked-model material. */
export function evaluateCheckProfiles(model: ModelState, stage: CheckProfileStage, sources: readonly CheckProfile[], limit = 50, observe?: (findings: readonly Finding[]) => void) {
  const rules = activeLintRules();
  const profiles = sources.slice().sort((a, b) => a.layer < b.layer ? -1 : a.layer > b.layer ? 1 : 0);
  const compiled = compile(stage, profiles, rules);
  const engine = new LintEngine(rules.map((rule) => {
    const floor = compiled.layered.get(rule.id)?.severity;
    if (!floor) return rule;
    // The catalog severity is a default. Never weaken a stronger finding emitted by the rule itself.
    return { ...rule, run: (ctx, el) => rule.run({ ...ctx, emit: (finding) => ctx.emit({ ...finding, severity: maxSeverity(finding.severity, floor) }) }, el) };
  }));
  engine.build(model);
  const availability = new Map(engine.availability(compiled.config).map((row) => [row.rule, row]));
  const bag = inspectLintRules(rules, compiled.config).filter((row) => row.enabled).map((row) => {
    const explicit = compiled.layered.get(row.id);
    const reason = row.scope === "edit" ? "Requires a before-and-after edit." : availability.get(row.id)?.reason ?? null;
    return {
      rule: row.id, version: row.version, configuredSeverity: explicit?.severity ?? row.severity,
      state: reason ? "not_checked" as const : "available" as const,
      ...(reason ? { reason } : {}),
      required: explicit?.requireAvailable ?? false,
      sources: explicit?.sources ?? [],
    };
  });
  const findings = engine.check({ config: compiled.config });
  observe?.(findings);
  const severity = { error: 0, warning: 0, info: 0 };
  for (const row of findings) severity[row.severity] += 1;
  const capped = Math.max(1, Math.min(100, Math.trunc(limit)));
  const requiredNotChecked = bag.filter((row) => row.required && row.state === "not_checked");
  return {
    stage, ruleset: compiled.ruleset, modelRevision: model.revision,
    configuredRules: bag,
    findingCounts: severity, totalFindings: findings.length, findings: findings.slice(0, capped),
    notChecked: bag.filter((row) => row.state === "not_checked").length,
    requiredNotCheckedCount: requiredNotChecked.length,
    requiredNotChecked: requiredNotChecked.slice(0, capped).map(({ rule, reason }) => ({ rule, reason })),
  };
}
