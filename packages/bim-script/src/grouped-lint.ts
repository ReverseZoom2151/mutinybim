import { LintDeadline, LintEngine, activeLintRules, inspectLintRules, readLintConfig, type Finding, type RuleDef, type Ruleset, type Severity } from "@permitzip/bim-lint";
import { canonicalJson, elementValues, recordsOfKinds, sha256HexOf, type ModelState } from "@permitzip/bim-kernel";
import { jsonBytes } from "./output";

export interface GroupedLintOptions {
  readonly ruleset?: Ruleset;
  readonly skipRules?: readonly string[];
  /** A time bound for the lint pass. A timeout is not an empty or complete result. */
  readonly budgetMs?: number;
  /** Read an exact bounded page of findings, for all groups or one rule/level. */
  readonly page?: LintFindingPageRequest;
}

export interface LintFindingPageCursor {
  /** Fingerprint of the sorted evidence, scope, model identity and revision. */
  readonly receipt: string;
  readonly offset: number;
}

export interface LintFindingPageRequest {
  readonly group?: { readonly rule: string; readonly level: string };
  readonly limit?: number;
  readonly after?: LintFindingPageCursor;
}

export type LintFindingPage =
  | { readonly status: "available"; readonly receipt: string; readonly total: number;
      readonly findings: readonly (LintFindingSample & Pick<Finding, "rule" | "at" | "ruleVersion">)[];
      readonly next?: LintFindingPageCursor }
  | { readonly status: "stale_cursor" | "time_budget_exceeded" }
  | { readonly status: "oversized_finding"; readonly findingId: string };

export interface LintFindingSample {
  readonly id: string;
  readonly severity: Severity;
  readonly elements: readonly string[];
  readonly message: string;
}

export interface LintFindingGroup {
  readonly rule: string;
  readonly level: string;
  readonly count: number;
  readonly bySeverity: Readonly<Record<Severity, number>>;
  readonly sample?: LintFindingSample;
}

export type LintRuleCheck =
  | { readonly rule: string; readonly status: "checked"; readonly subjects: number }
  | { readonly rule: string; readonly status: "partial"; readonly subjects: number }
  | { readonly rule: string; readonly status: "skipped"; readonly reason: "disabled" | "outside_ruleset" | "no_targets" | "time_budget_exceeded" }
  | { readonly rule: string; readonly status: "unsupported"; readonly reason: string };

export interface GroupedLintReport {
  readonly ruleset: Ruleset;
  readonly modelCoverage: "complete_native_model" | "script_slice_only";
  readonly linkedModels: "excluded";
  /** A cut-off has no authoritative total. */
  readonly total: number | null;
  readonly evaluation: "finished" | "time_budget_exceeded";
  readonly coverageStatus: "complete_configured_native_scope" | "partial";
  readonly page?: LintFindingPage;
  readonly groups: readonly LintFindingGroup[];
  readonly omittedGroups: number;
  /** Findings in the omitted groups. Counts on shown groups include their entire group, not only the sample. */
  readonly omittedFindings: number;
  readonly coverage: {
    readonly checked: number;
    readonly skipped: number;
    readonly unsupported: number;
    readonly partial: number;
    readonly rules: readonly LintRuleCheck[];
    readonly omittedRules: number;
    /** Openings in the read scope whose host is absent or unreadable. */
    readonly unreadOpeningHosts: number;
  };
}

/** Leave ample room below the script report's 16 KiB limit, including its wrapper and label. */
const GROUP_BYTES = 7_000;
const COVERAGE_BYTES = 4_000;
const SAMPLE_BYTES = 1_000;
const PAGE_BYTES = 3_000;
const MAX_PAGE_ROWS = 16;
const MAX_GROUPS = 16;
const MAX_RULE_DETAILS = 30;

/** Keep exact stable IDs, never truncated ones. Unusually large rows can be left out instead. */
function bounded<T>(items: Iterable<T>, limit: number, maxBytes: number): T[] {
  const out: T[] = [];
  let bytes = 2; // JSON array brackets.
  for (const item of items) {
    if (out.length >= limit) break;
    const rowBytes = jsonBytes(item) + (out.length ? 1 : 0);
    if (bytes + rowBytes > maxBytes) continue;
    out.push(item);
    bytes += rowBytes;
  }
  return out;
}

function groupFindings(findings: readonly Finding[]) {
  const groups = new Map<string, {
    rule: string; level: string; count: number; bySeverity: Record<Severity, number>; sample?: LintFindingSample;
  }>();
  for (const f of findings) {
    const key = JSON.stringify([f.rule, f.at.level]);
    let group = groups.get(key);
    if (!group) {
      const sample = { id: f.id, severity: f.severity, elements: f.elementIds, message: f.message };
      group = {
        rule: f.rule, level: f.at.level, count: 0, bySeverity: { error: 0, warning: 0, info: 0 },
        ...(jsonBytes(sample) <= SAMPLE_BYTES ? { sample } : {}),
      };
      groups.set(key, group);
    }
    group.count++;
    group.bySeverity[f.severity]++;
  }
  // The engine orders findings worst first, then by stable ID. A group's first
  // instance determines both its rank and its representative sample.
  const visible = bounded(groups.values(), MAX_GROUPS, GROUP_BYTES);
  return {
    total: findings.length,
    groups: visible,
    omittedGroups: groups.size - visible.length,
    omittedFindings: findings.length - visible.reduce((n, group) => n + group.count, 0),
  };
}

/** Preserve every offender ID. If the next finding does not fit, report it instead of silently stepping over it. */
function findingPage(
  model: ModelState, config: ReturnType<typeof readLintConfig>, complete: boolean,
  findings: readonly Finding[], request: LintFindingPageRequest,
): LintFindingPage {
  const group = request.group;
  const rows = group ? findings.filter((f) => f.rule === group.rule && f.at.level === group.level) : findings;
  const receipt = `sha256:${sha256HexOf(canonicalJson([
    "grouped-lint-page-v1", model.modelId, model.revision, complete, config, group ?? null,
    elementValues(model.elements).map((el) => el.id).sort(), rows,
  ]))}`;
  if (request.after && (request.after.receipt !== receipt || !Number.isSafeInteger(request.after.offset) ||
      request.after.offset <= 0 || request.after.offset >= rows.length)) return { status: "stale_cursor" };
  const offset = request.after?.offset ?? 0;
  const limit = request.limit ?? MAX_PAGE_ROWS;
  const page: (LintFindingSample & Pick<Finding, "rule" | "at" | "ruleVersion">)[] = [];
  let bytes = 2;
  for (let i = offset; i < rows.length && page.length < limit; i++) {
    const f = rows[i]!;
    const row = { id: f.id, rule: f.rule, at: f.at, severity: f.severity, elements: f.elementIds,
      message: f.message, ...(f.ruleVersion === undefined ? {} : { ruleVersion: f.ruleVersion }) };
    const size = jsonBytes(row) + (page.length ? 1 : 0);
    if (bytes + size > PAGE_BYTES) {
      if (!page.length) return { status: "oversized_finding", findingId: f.id };
      break;
    }
    page.push(row);
    bytes += size;
  }
  const next = offset + page.length;
  return { status: "available", total: rows.length, receipt, findings: page,
    ...(next < rows.length ? { next: { receipt, offset: next } } : {}) };
}

/**
 * Same lint engine and rules as the existing report, with an instrumented
 * rule list in this opt-in read only. Availability and invocation counters
 * come from that very execution, not from assumptions about what a rule ran on.
 */
export function evaluateGroupedLint(model: ModelState, options: GroupedLintOptions, complete: boolean, sourceRules = activeLintRules()): GroupedLintReport {
  if (options.budgetMs !== undefined && (!Number.isFinite(options.budgetMs) || options.budgetMs <= 0 || options.budgetMs > 10_000)) {
    throw new Error("Choose a grouped lint budget above zero and at most 10,000 ms.");
  }
  const limit = options.page?.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_ROWS)) {
    throw new Error(`Choose a grouped lint page size from 1 to ${MAX_PAGE_ROWS}.`);
  }
  const config = readLintConfig({
    ruleset: options.ruleset ?? "coordination",
    include_linked: false,
    ...(options.skipRules ? { disabled_rules: [...options.skipRules] } : {}),
  });
  const ran = new Map<string, number>();
  const unavailable = new Map<string, string>();
  const tracked: RuleDef[] = sourceRules.map((rule) => ({
    ...rule,
    available(ctx) {
      const reason = rule.available?.(ctx) ?? null;
      if (reason !== null) unavailable.set(rule.id, reason);
      return reason;
    },
    run(ctx, el) {
      ran.set(rule.id, (ran.get(rule.id) ?? 0) + 1);
      rule.run(ctx, el);
    },
  }));
  const engine = new LintEngine(tracked);
  const deadline = options.budgetMs === undefined ? undefined : performance.now() + options.budgetMs;
  let findings: readonly Finding[] = [];
  let timedOut = false;
  try {
    engine.build(model);
    if (deadline !== undefined && performance.now() > deadline) throw new LintDeadline();
    findings = engine.check({ config, ...(deadline === undefined ? {} : { deadline }) });
    if (deadline !== undefined && performance.now() > deadline) throw new LintDeadline();
  } catch (error) {
    if (!(error instanceof LintDeadline)) throw error;
    timedOut = true;
  }
  const summary = timedOut ? { total: null, groups: [], omittedGroups: 0, omittedFindings: 0 } : groupFindings(findings);
  const unreadOpeningHosts = recordsOfKinds(model.elements, ["opening"]).reduce((count, el) =>
    count + (el.kind === "opening" && !model.elements[el.hostId] ? 1 : 0), 0);
  const page = options.page && (timedOut ? { status: "time_budget_exceeded" } as const : findingPage(model, config, complete, findings, options.page));

  const partial: LintRuleCheck[] = [];
  const checked: LintRuleCheck[] = [], skipped: LintRuleCheck[] = [], disabledChecks: LintRuleCheck[] = [], unsupported: LintRuleCheck[] = [];
  const disabled = new Set(config.disabled_rules);
  for (const { id, enabled } of inspectLintRules(sourceRules, config)) {
    const reason = unavailable.get(id);
    const subjects = ran.get(id);
    if (reason !== undefined) unsupported.push({ rule: id, status: "unsupported", reason });
    else if (subjects) {
      if (timedOut) partial.push({ rule: id, status: "partial", subjects });
      else checked.push({ rule: id, status: "checked", subjects });
    }
    else if (!enabled && disabled.has(id)) disabledChecks.push({ rule: id, status: "skipped", reason: "disabled" });
    else skipped.push({ rule: id, status: "skipped", reason: enabled ? (timedOut ? "time_budget_exceeded" : "no_targets") : "outside_ruleset" });
  }
  const rules = bounded([...unsupported, ...partial, ...disabledChecks, ...checked, ...skipped], MAX_RULE_DETAILS, COVERAGE_BYTES);
  const skippedCount = skipped.length + disabledChecks.length;

  return {
    ruleset: config.ruleset, modelCoverage: complete ? "complete_native_model" : "script_slice_only", linkedModels: "excluded",
    ...summary, ...(page ? { page } : {}), evaluation: timedOut ? "time_budget_exceeded" : "finished",
    coverageStatus: timedOut || !complete || unreadOpeningHosts > 0 || unsupported.length > 0 ? "partial" : "complete_configured_native_scope",
    coverage: { checked: checked.length, skipped: skippedCount, unsupported: unsupported.length, partial: partial.length, unreadOpeningHosts, rules, omittedRules: checked.length + skippedCount + partial.length + unsupported.length - rules.length },
  };
}
