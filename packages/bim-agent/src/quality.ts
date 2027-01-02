// SPDX-License-Identifier: Apache-2.0
//
// Quality rounds: after the LLM's edits land, the loop runs MutinyBIM's model checks read-only and, when they find
// something, gives the findings back for a bounded number of fix rounds. Off by default.
//
//   check   when the LLM would finish and an edit landed since the last check, the checker reads the model. The default
//           one uses two core tools the run already has: a read-only kit script through bim_run_script
//           (checks.clashes on the elements the run changed) and bim_validation_issues (the model invariants, kept to
//           the same elements). No LLM call.
//   round   round 0 is the check after the first edits; round k the check after fix round k. Each is recorded with
//           its error, warning and per-rule counts, in the result and in the run record.
//   fix     the findings go back inside <tool-data> marks, with a note to fix them in a new script. Every fix goes
//           through check, preview and apply, and the host's approval, like any other edit.
//   stop    no findings (clean); no fewer findings than the round before, or no edit landed in a fix round
//           (no_progress); the rounds are used up (rounds); no AI call left (steps); or the check failed (check_failed).
//
// The loop never counts a finding as fixed on the LLM's word: only the next check's count does.

import { z } from "zod";
import { toolDataBlock } from "./kept";
import { redactSecrets } from "./problems";
import { AGENT_TOOLS, type AgentTools } from "./tools";

/** The core read the default checker uses beside the check script. */
export const QUALITY_VALIDATION_TOOL = "bim_validation_issues";
/** Findings shown to the LLM in one fix round at most (default). Every finding still counts. */
export const DEFAULT_QUALITY_MAX_FINDINGS = 20;
/** Findings one check asks the kit for at most. */
export const QUALITY_CHECK_CAP = 200;
/** Changed element ids one check looks at, at most. */
export const QUALITY_MAX_IDS = 500;

export interface QualityFinding {
  /** The check rule, or the validation issue's code. */
  readonly rule: string;
  readonly severity: "error" | "warning";
  readonly message: string;
  readonly elementIds: readonly string[];
  /** How to fix it, when the rule says. */
  readonly hint?: string;
}

export interface QualityCheckInput {
  readonly modelId: string;
  /** 0 after the first edits, k after fix round k. */
  readonly round: number;
  /** Every element id the run's saved applies named so far. Empty when they named none: the whole model is checked. */
  readonly changedIds: readonly string[];
  /** The destination of the last saved apply, when it named one. */
  readonly projectId: string | null;
  readonly branch: string | null;
  readonly signal?: AbortSignal;
}

export interface QualityCheckResult {
  readonly findings: readonly QualityFinding[];
  /** True when a source hit its cap, so there may be more findings than counted. */
  readonly truncated?: boolean;
}

/** Reads the model after the run's edits. Must not change it. A throw is a failed check: the rounds stop. */
export type QualityChecker = (input: QualityCheckInput) => Promise<QualityCheckResult>;

export interface AgentQualityOptions {
  /** Fix rounds at most. 0, the default, is off: no check runs and nothing is added to the result. */
  readonly rounds: number;
  /** Default: `coreToolsChecker` on the run's tools. */
  readonly checker?: QualityChecker;
  /** Findings shown to the LLM a round at most (default 20). */
  readonly maxFindings?: number;
}

export type QualityStop = "clean" | "no_progress" | "rounds" | "steps" | "check_failed";

/** One check of the model, as the run recorded it. */
export interface AgentQualityRound {
  readonly round: number;
  /** The AI call the check followed. */
  readonly step: number;
  readonly status: "checked" | "failed";
  readonly errors: number;
  readonly warnings: number;
  readonly total: number;
  /** Findings per rule. */
  readonly byRule: Readonly<Record<string, number>>;
  readonly truncated: boolean;
  /** What the run did next: gave the findings back for a fix, or stopped the rounds. */
  readonly then: "fix" | QualityStop;
}

export interface AgentQuality {
  /** The fix rounds allowed. */
  readonly maxRounds: number;
  readonly rounds: readonly AgentQualityRound[];
  /** Fix rounds given to the LLM. */
  readonly fixRounds: number;
  /** Why the rounds stopped; null when no edit landed, or the run ended during a fix round. */
  readonly stop: QualityStop | null;
}

const BY_RULE_KEYS = 20;
const SHORT = 160;

const short = (s: string, max = SHORT) => {
  const t = redactSecrets(s).replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** The read-only kit script the default checker runs: checks.clashes on the changed ids (the whole model when none). */
export function qualityCheckScript(ids: readonly string[]): string {
  const list = JSON.stringify(ids.slice(0, QUALITY_MAX_IDS));
  return `import { checks, defineScript } from "@permitzip/bim-script";

const IDS: readonly string[] = ${list};

export default defineScript({
  kind: "report",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Model checks on the agent's edits");
    const spec = { minSeverity: "warning" as const, maxFindings: ${QUALITY_CHECK_CAP} };
    const found = IDS.length ? checks.clashes(ctx, { ...spec, ids: IDS, involving: true }) : checks.clashes(ctx, { ...spec, scope: "all" });
    ctx.report("quality-findings", found.map((f) => ({
      rule: f.rule, severity: f.severity, message: f.message, elementIds: f.elementIds, ...(f.fix ? { hint: f.fix.hint } : {}),
    })));
  },
});
`;
}

// Tool answers are data from outside this module. Check each once, here; keep open value lists as plain strings.
const findingRow = z.looseObject({
  rule: z.string(), severity: z.string(), message: z.string(), elementIds: z.array(z.string()), hint: z.string().optional(),
});
const reportAnswer = z.looseObject({
  status: z.literal("reported"),
  report: z.array(z.looseObject({ label: z.string(), value: z.unknown() })),
});
const issuesAnswer = z.looseObject({
  total: z.number().optional(),
  issues: z.array(z.looseObject({ code: z.string(), message: z.string(), elementIds: z.array(z.string()) })),
});

/**
 * The default checker: the run's own core tools, read-only. A kit script through bim_run_script runs checks.clashes on
 * the changed elements (warnings and errors), and bim_validation_issues lists the model invariants on them (each an
 * error). Throws when the script does not report, so the rounds stop instead of guessing.
 */
export function coreToolsChecker(tools: AgentTools): QualityChecker {
  return async (input) => {
    const target = {
      model_id: input.modelId,
      ...(input.projectId ? { project_id: input.projectId } : {}),
      ...(input.branch ? { branch: input.branch } : {}),
    };
    const ran = await tools.call(AGENT_TOOLS.run, { ...target, script: { source: qualityCheckScript(input.changedIds) } }, undefined, input.signal);
    const report = reportAnswer.safeParse(ran.body);
    if (ran.isError || !report.success) {
      const why = typeof ran.body.message === "string" ? ran.body.message : typeof ran.body.status === "string" ? ran.body.status : "no report";
      throw new Error(`the check script did not report (${short(why)})`);
    }
    const rows = report.data.report.find((r) => r.label === "quality-findings");
    const parsedRows = z.array(findingRow).safeParse(rows?.value);
    if (!parsedRows.success) throw new Error("the check script's report is not a list of findings");
    const findings: QualityFinding[] = parsedRows.data.map((f) => ({
      rule: f.rule, severity: f.severity === "error" ? "error" : "warning", message: f.message, elementIds: f.elementIds,
      ...(f.hint ? { hint: f.hint } : {}),
    }));
    let truncated = parsedRows.data.length >= QUALITY_CHECK_CAP;

    const listed = await tools.list();
    if (listed.some((t) => t.name === QUALITY_VALIDATION_TOOL)) {
      const answer = await tools.call(QUALITY_VALIDATION_TOOL, { ...target, limit: 500 }, undefined, input.signal);
      const issues = issuesAnswer.safeParse(answer.body);
      if (answer.isError || !issues.success) throw new Error(`${QUALITY_VALIDATION_TOOL} did not list issues`);
      const changed = new Set(input.changedIds);
      const mine = issues.data.issues.filter((i) => changed.size === 0 || i.elementIds.some((id) => changed.has(id)));
      for (const i of mine) findings.push({ rule: i.code, severity: "error", message: i.message, elementIds: i.elementIds });
      if ((issues.data.total ?? 0) > issues.data.issues.length) truncated = true;
    }
    return { findings, truncated };
  };
}

/** What a check found, in counts. */
export function countFindings(findings: readonly QualityFinding[]): Pick<AgentQualityRound, "errors" | "warnings" | "total" | "byRule"> {
  const byRule: Record<string, number> = {};
  let errors = 0;
  for (const f of findings) {
    if (f.severity === "error") errors++;
    const key = short(f.rule, 80);
    if (key in byRule || Object.keys(byRule).length < BY_RULE_KEYS) byRule[key] = (byRule[key] ?? 0) + 1;
  }
  return { errors, warnings: findings.length - errors, total: findings.length, byRule };
}

/** The note that gives the findings back. The instruction stays outside the data marks; the findings are data. */
export function qualityFeedback(findings: readonly QualityFinding[], round: number, maxRounds: number, maxShown: number, truncated: boolean): string {
  const { errors, warnings, total } = countFindings(findings);
  // Errors first, so a short list still shows what matters most.
  const shown = [...findings].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1)).slice(0, maxShown).map((f) => ({
    rule: short(f.rule, 80), severity: f.severity, message: short(f.message), elementIds: f.elementIds.slice(0, 8),
    ...(f.hint ? { hint: short(f.hint, 300) } : {}),
  }));
  const more = total > shown.length || truncated ? ` The list shows ${shown.length}; fix those first.` : "";
  return `MutinyBIM's model checks found ${total} problem${total === 1 ? "" : "s"} (${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}) ` +
    `on the elements this run changed. This is fix round ${round} of at most ${maxRounds}.${more} ` +
    "Fix them with a new script: check it, preview it and apply it as before; each apply is approved as usual. " +
    "Change only what the findings name, and never redo an edit that already landed. If a finding is intended or cannot be fixed, say so in your summary.\n" +
    toolDataBlock("model-checks", JSON.stringify(shown));
}

/** One line for the summary: what the checks found after each round. */
export function qualityLine(q: AgentQuality): string | null {
  if (!q.rounds.length) return null;
  const counts = q.rounds.map((r) => (r.status === "failed" ? "check failed" : `${r.total}`)).join(" → ");
  const fixes = `${q.fixRounds} fix round${q.fixRounds === 1 ? "" : "s"}`;
  const why: Record<QualityStop, string> = {
    clean: "no findings left",
    no_progress: "the findings did not go down",
    rounds: "the fix rounds were used up",
    steps: "no AI call was left",
    check_failed: "the check failed",
  };
  return `Model checks after the edits, findings by round: ${counts} (${fixes}${q.stop ? `; stopped: ${why[q.stop]}` : ""}).`;
}

/** The rounds of one run: when to check, what to record, and whether to give the findings back. */
export class QualityRounds {
  readonly maxRounds: number;
  private readonly maxShown: number;
  private readonly rounds: AgentQualityRound[] = [];
  private fixRounds = 0;
  private stop: QualityStop | null = null;
  /** How many applies the last check had seen. */
  private seen = 0;

  constructor(options: AgentQualityOptions, private readonly checker: QualityChecker) {
    this.maxRounds = options.rounds;
    this.maxShown = options.maxFindings ?? DEFAULT_QUALITY_MAX_FINDINGS;
  }

  /** Options a run can use; a sentence saying what is wrong otherwise. */
  static invalid(options: AgentQualityOptions): string | null {
    if (!Number.isSafeInteger(options.rounds) || options.rounds < 0) return "quality.rounds must be a non-negative whole number.";
    if (options.maxFindings !== undefined && (!Number.isSafeInteger(options.maxFindings) || options.maxFindings < 1)) {
      return "quality.maxFindings must be a positive whole number.";
    }
    return null;
  }

  result(): AgentQuality {
    return { maxRounds: this.maxRounds, rounds: [...this.rounds], fixRounds: this.fixRounds, stop: this.stop };
  }

  /**
   * Called when the LLM would finish. Returns the note that starts a fix round, or null when the run may finish.
   * `applies` are the run's applies so far; `canCall` is false when no AI call is left.
   */
  async afterWork(input: {
    readonly step: number;
    readonly modelId: string;
    readonly applies: readonly { readonly landed: boolean; readonly evidence: { readonly changedIds: readonly string[]; readonly projectId: string | null; readonly branch: string | null } | null }[];
    readonly canCall: boolean;
    readonly signal?: AbortSignal;
    readonly onRound?: (round: AgentQualityRound) => void;
  }): Promise<string | null> {
    if (this.stop !== null) return null;
    const landedSince = input.applies.slice(this.seen).some((a) => a.landed);
    this.seen = input.applies.length;
    if (!landedSince) {
      // A fix round that saved nothing cannot have fixed anything: the next check would say the same.
      if (this.rounds.length) this.stop = "no_progress";
      return null;
    }
    const landed = input.applies.filter((a) => a.landed);
    const last = landed.at(-1)?.evidence ?? null;
    const changedIds = [...new Set(landed.flatMap((a) => a.evidence?.changedIds ?? []))];
    const round = this.rounds.length;
    const record = (r: Omit<AgentQualityRound, "round" | "step">) => {
      const full = { round, step: input.step, ...r };
      this.rounds.push(full);
      input.onRound?.(full);
    };

    let checked: QualityCheckResult;
    try {
      checked = await this.checker({
        modelId: input.modelId, round, changedIds, projectId: last?.projectId ?? null, branch: last?.branch ?? null,
        ...(input.signal ? { signal: input.signal } : {}),
      });
    } catch {
      this.stop = "check_failed";
      record({ status: "failed", errors: 0, warnings: 0, total: 0, byRule: {}, truncated: false, then: "check_failed" });
      return null;
    }
    const counts = countFindings(checked.findings);
    const truncated = checked.truncated === true;
    const before = this.rounds.at(-1);
    const stop: QualityStop | null = counts.total === 0 ? "clean"
      : before && before.status === "checked" && counts.total >= before.total ? "no_progress"
      : this.fixRounds >= this.maxRounds ? "rounds"
      : !input.canCall ? "steps"
      : null;
    this.stop = stop;
    record({ status: "checked", ...counts, truncated, then: stop ?? "fix" });
    if (stop) return null;
    this.fixRounds++;
    return qualityFeedback(checked.findings, this.fixRounds, this.maxRounds, this.maxShown, truncated);
  }
}
