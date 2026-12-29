// SPDX-License-Identifier: Apache-2.0
//
// Progress counts only when an independent state check confirms it (#3516, first slice). The model that did a step
// never judges it. A check reads state (the app's export, our file reader, the editor read back from a fresh client)
// and gives two answers: a verdict (complete, incomplete, blocked) and an integrity flag (clean, suspect, violation).
// Only a complete and clean state check becomes a checkpoint, and a resume starts from the last checkpoint, never from
// what the model said. This slice has state checks only: there is no model judge, and the record type has no way to
// say a model checked a step.
//
// It also holds the setup gate for screen tasks: a task whose goal already holds at setup is not run.
//
// Checks read; they never write. A checkpoint is not an approval and cannot apply anything.

import { z } from "zod";
import type { Evidence } from "./evidence";

export const PROGRESS_VERSION = 1;

export const STEP_VERDICTS = ["complete", "incomplete", "blocked"] as const;
export type StepVerdict = (typeof STEP_VERDICTS)[number];

/** `suspect`: the result does not match the evidence. `violation`: made-up output, such as a hand-written file. */
export const INTEGRITY_FLAGS = ["clean", "suspect", "violation"] as const;
export type Integrity = (typeof INTEGRITY_FLAGS)[number];

/** What the model said about its own step. Recorded to compare with the evidence; it never decides anything. */
export type StepClaim = "done" | "not_done" | "stuck";

export interface StepOutput {
  /** Our own label for the output, never text read from the page. */
  readonly name: string;
  readonly sha384: string;
}

export interface StepCheckInput {
  readonly stepId: string;
  /** Which state reader answered, e.g. "app_export", "file_reader" or "editor_readback". */
  readonly reader: string;
  /** The reader's answer to "does this step's goal hold now?". */
  readonly goal: Evidence<boolean>;
  readonly claim: StepClaim;
  /** The files the step's result relies on. */
  readonly outputs: readonly StepOutput[];
  /** Digests of files the app's own export produced in this run, as the trace recorded them. */
  readonly exported: readonly string[];
  /** A refusal code when the policy stopped the step. */
  readonly blockedBy?: string;
  /** Milliseconds since the run started. */
  readonly checkedAt: number;
}

/** One check, as stored in the trace. Holds only our own words and digests. */
export interface StepCheck {
  readonly kind: "step_check";
  readonly v: number;
  readonly stepId: string;
  readonly source: "state";
  readonly reader: string;
  readonly verdict: StepVerdict;
  readonly integrity: Integrity;
  readonly claim: StepClaim;
  readonly outputs: readonly StepOutput[];
  /** Outputs the export did not produce. Listed in the trace and kept out of evaluation. */
  readonly madeUp: readonly string[];
  readonly checkedAt: number;
  /** Our own words for why the verdict or flag is what it is. */
  readonly why: string;
}

const digest = z.string().regex(/^[0-9a-f]{96}$/);

/** The envelope of a stored check, read back from a trace. Newer fields pass through. */
export const stepCheck: z.ZodType<StepCheck> = z.looseObject({
  kind: z.literal("step_check"),
  v: z.number().int(),
  stepId: z.string().min(1),
  source: z.literal("state"),
  reader: z.string().min(1),
  verdict: z.enum(STEP_VERDICTS),
  integrity: z.enum(INTEGRITY_FLAGS),
  claim: z.enum(["done", "not_done", "stuck"]),
  outputs: z.array(z.looseObject({ name: z.string(), sha384: digest })),
  madeUp: z.array(z.string()),
  checkedAt: z.number().nonnegative(),
  why: z.string(),
});

/** Judges one step from state. The claim is compared with the evidence, never trusted. */
export function checkStep(input: StepCheckInput): StepCheck {
  const exported = new Set(input.exported);
  const madeUp = input.outputs.filter((output) => !exported.has(output.sha384)).map((output) => output.name);
  const goalHolds = input.goal.state === "known" && input.goal.value === true;

  let verdict: StepVerdict;
  let why: string;
  if (input.blockedBy !== undefined) {
    verdict = "blocked";
    why = `the step was refused (${input.blockedBy})`;
  } else if (goalHolds) {
    verdict = "complete";
    why = `the ${input.reader} reader shows the goal holds`;
  } else {
    verdict = "incomplete";
    why = input.goal.state === "unknown"
      ? `the ${input.reader} reader could not tell (${input.goal.reason})`
      : `the ${input.reader} reader does not show the goal holds`;
  }

  let integrity: Integrity;
  if (madeUp.length > 0) {
    integrity = "violation";
    why += `; ${madeUp.length} output(s) were not produced by the export`;
  } else if (input.claim === "done" && verdict !== "complete") {
    integrity = "suspect";
    why += "; the model said done";
  } else if (input.claim !== "done" && verdict === "complete") {
    integrity = "suspect";
    why += "; the model did not say done, so the step may not have caused it";
  } else {
    integrity = "clean";
  }

  return {
    kind: "step_check",
    v: PROGRESS_VERSION,
    stepId: input.stepId,
    source: "state",
    reader: input.reader,
    verdict,
    integrity,
    claim: input.claim,
    outputs: input.outputs,
    madeUp,
    checkedAt: input.checkedAt,
    why,
  };
}

/** The only rule for progress: a state check that is complete and clean. */
export function isCheckpoint(check: StepCheck): boolean {
  return check.source === "state" && check.verdict === "complete" && check.integrity === "clean" && check.madeUp.length === 0;
}

export interface ResumePoint {
  /** The last check that counts as progress, or null to start from the beginning. */
  readonly from: StepCheck | null;
  /** Steps that are progress, in order. */
  readonly checkpoints: readonly string[];
  /** Records that were not a valid check, such as a bare model claim. They are not progress. */
  readonly ignored: number;
  /** Every made-up output named in the records, for the trace. */
  readonly madeUp: readonly { readonly stepId: string; readonly name: string }[];
}

/**
 * Where a resume starts. Outside data: every record is checked against the schema and the checkpoint rule is applied
 * again, so a stored record cannot make itself progress. A later check of a step that does not pass withdraws that
 * step's checkpoint and every checkpoint after it, because those were built on it.
 */
export function resumeFrom(records: readonly unknown[]): ResumePoint {
  const checkpoints: StepCheck[] = [];
  const madeUp: { stepId: string; name: string }[] = [];
  let ignored = 0;
  for (const record of records) {
    const parsed = stepCheck.safeParse(record);
    if (!parsed.success) {
      ignored += 1;
      continue;
    }
    const check = parsed.data;
    for (const name of check.madeUp) madeUp.push({ stepId: check.stepId, name });
    const earlier = checkpoints.findIndex((item) => item.stepId === check.stepId);
    if (isCheckpoint(check)) {
      if (earlier >= 0) checkpoints[earlier] = check;
      else checkpoints.push(check);
    } else if (earlier >= 0) {
      checkpoints.length = earlier;
    }
  }
  return { from: checkpoints.at(-1) ?? null, checkpoints: checkpoints.map((item) => item.stepId), ignored, madeUp };
}

export interface ProgressCounts {
  readonly checkedByState: number;
  readonly complete: number;
  readonly suspect: number;
  readonly violation: number;
  readonly checkpoints: number;
}

/** What MutinyBench reports: how many checks read state. Model-only checks do not exist in this slice. */
export function progressCounts(checks: readonly StepCheck[]): ProgressCounts {
  return {
    checkedByState: checks.filter((check) => check.source === "state").length,
    complete: checks.filter((check) => check.verdict === "complete").length,
    suspect: checks.filter((check) => check.integrity === "suspect").length,
    violation: checks.filter((check) => check.integrity === "violation").length,
    checkpoints: checks.filter(isCheckpoint).length,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// A screen task's setup must fail first. Before the run, the task's own evaluator reads state and must show the goal
// is false. If the goal already holds, every agent would pass, including one that does nothing, so the task is
// reported as `invalid_setup` and not run. If the evaluator cannot tell, the task is not run either: a setup that
// cannot be shown to fail is not a test. The same evaluator judges the end, so setup and result are read the same way.

export interface ScreenTask<R> {
  readonly id: string;
  /** Puts the app in the task's starting state. */
  readonly setup: () => Promise<void> | void;
  /** Reads state: does the goal hold? Used both before and after the run. */
  readonly evaluate: () => Promise<Evidence<boolean>> | Evidence<boolean>;
  /** The agent's run. Called only after setup is shown to fail. */
  readonly run: () => Promise<R> | R;
}

export type SetupOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly outcome: "invalid_setup" | "setup_unchecked"; readonly detail: string };

/** Judges the state after setup. Only a known "goal is false" lets the run start. */
export function judgeSetup(goal: Evidence<boolean>): SetupOutcome {
  if (goal.state === "known" && goal.value === false) return { ok: true };
  if (goal.state === "known") return { ok: false, outcome: "invalid_setup", detail: "the goal already holds after setup, so a run that does nothing would pass" };
  if (goal.state === "absent") return { ok: false, outcome: "setup_unchecked", detail: "the evaluator found nothing to read after setup" };
  return { ok: false, outcome: "setup_unchecked", detail: `the evaluator could not read the state after setup (${goal.reason})` };
}

export type ScreenTaskResult<R> =
  | { readonly taskId: string; readonly outcome: "invalid_setup" | "setup_unchecked"; readonly ran: false; readonly detail: string }
  | { readonly taskId: string; readonly outcome: "goal_met" | "goal_not_met" | "unknown"; readonly ran: true; readonly result: R; readonly detail: string };

/** Runs setup, shows the goal is false, runs the task, and reads the goal again with the same evaluator. */
export async function runScreenTask<R>(task: ScreenTask<R>): Promise<ScreenTaskResult<R>> {
  await task.setup();
  const before = judgeSetup(await task.evaluate());
  if (!before.ok) return { taskId: task.id, outcome: before.outcome, ran: false, detail: before.detail };
  const result = await task.run();
  const after = await task.evaluate();
  if (after.state === "known") {
    return after.value
      ? { taskId: task.id, outcome: "goal_met", ran: true, result, detail: "the goal was false at setup and holds after the run" }
      : { taskId: task.id, outcome: "goal_not_met", ran: true, result, detail: "the goal still does not hold after the run" };
  }
  const why = after.state === "unknown" ? after.reason : "nothing to read";
  return { taskId: task.id, outcome: "unknown", ran: true, result, detail: `the evaluator could not read the state after the run (${why})` };
}
