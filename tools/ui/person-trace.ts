// SPDX-License-Identifier: Apache-2.0
//
// Part of permitzip/mutinybim#3507: writes the person-answer session's trace
// lines (`PersonTraceLine` from `advanceSession` in `person-answer.ts`) through
// the computer-use trace store (`TraceStoreWriter` in `trace-store.ts`).
//
// - Each card, hand-over and resume becomes one `step` line whose action is
//   `person_card`, `person_hand_over` or `person_resume`. The person's answer
//   goes in the line's `result`; the screen action the card asked about goes in
//   `stepAction`.
// - The person's typed reason, and the provider's explanation (text from
//   outside), go through `redactScreenText` from `secret-redaction.ts` before
//   the line is handed to the store. The store then applies its own redaction
//   (`redactTraceRecord`) as it does to every line.
// - The screenshot the card showed is recorded only as the line's `sha384:`
//   digest. This module never receives screenshot bytes, so nothing is written
//   under the store's blob folder even when the session opted in to screenshots.
// - A write that fails is reported as `{ ok: false }`, never swallowed: a
//   thrown error (only its class and code, never its message, which can carry
//   a path) or a store that has stopped at its budget.

import type { PersonTraceLine } from "./person-answer";
import { redactScreenText } from "./secret-redaction";
import {
  redactTraceError,
  type RecordStepInput,
  type RecordStepOutcome,
  type RedactedTraceError,
  type TraceLine,
} from "./trace-store";

/** The part of `TraceStoreWriter` this module uses. */
export interface PersonTraceSink {
  recordStep(input: RecordStepInput): RecordStepOutcome;
}

export const PERSON_TRACE_ACTIONS = ["person_card", "person_hand_over", "person_resume"] as const;
export type PersonTraceAction = (typeof PERSON_TRACE_ACTIONS)[number];

export type WritePersonTraceResult =
  | { readonly ok: true; readonly line: TraceLine }
  | {
      readonly ok: false;
      readonly errorCode: "trace_write_failed";
      readonly message: string;
      readonly error: Pick<RedactedTraceError, "type" | "code">;
    }
  | { readonly ok: false; readonly errorCode: "trace_stopped"; readonly message: string };

const actionFor = (kind: PersonTraceLine["kind"]): PersonTraceAction => `person_${kind}`;

/** The step input for one person trace line: fixed words and digests, with outside text redacted first. */
export function personTraceStepInput(line: PersonTraceLine, step: number): RecordStepInput {
  const extra: Record<string, unknown> = { t: line.t };
  if (line.source !== undefined) extra.source = line.source;
  if (line.explanation !== undefined) extra.explanation = redactScreenText(line.explanation);
  if (line.action !== undefined) extra.stepAction = line.action;
  if (line.stepDigest !== undefined) extra.stepDigest = line.stepDigest;
  if (line.screenshotDigest !== undefined) extra.screenshotDigest = line.screenshotDigest;
  if (line.reason !== undefined) extra.reason = redactScreenText(line.reason);
  if (line.handedOverMs !== undefined) extra.handedOverMs = line.handedOverMs;
  return {
    step,
    action: actionFor(line.kind),
    timestamp: new Date(line.t).toISOString(),
    ...(line.viewId !== undefined ? { viewId: line.viewId } : {}),
    ...(line.answer !== undefined ? { result: line.answer } : {}),
    extra,
  };
}

/**
 * Writes one person trace line through the trace store. `step` is the trace's
 * step number for this line. A failure comes back as `{ ok: false }`.
 */
export function writePersonTraceLine(sink: PersonTraceSink, line: PersonTraceLine, step: number): WritePersonTraceResult {
  let outcome: RecordStepOutcome;
  try {
    outcome = sink.recordStep(personTraceStepInput(line, step));
  } catch (error) {
    // The store can retain a local diagnostic. A caller of this adapter
    // gets only identifiers, even for a sink that throws a plain record.
    const { type, code } = redactTraceError(error);
    const redacted = {
      type: /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(type) ? type : "Error",
      ...(code && /^[a-zA-Z0-9_-]{1,64}$/.test(code) ? { code } : {}),
    };
    return {
      ok: false,
      errorCode: "trace_write_failed",
      message: `the ${actionFor(line.kind)} trace line was not written (${redacted.code ?? redacted.type})`,
      error: redacted,
    };
  }
  if (!outcome.recorded || outcome.line === undefined) {
    const limit = outcome.budgetExceeded?.limit;
    return {
      ok: false,
      errorCode: "trace_stopped",
      message: `the trace has stopped${limit ? ` at its ${limit} budget` : ""}; the ${actionFor(line.kind)} line was not written`,
    };
  }
  return { ok: true, line: outcome.line };
}
