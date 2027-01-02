// SPDX-License-Identifier: Apache-2.0
//
// What one bim_apply_output answer says landed, as the run records it. Shared by the tool-calling loop and text mode,
// so both read an apply the same way: saved, or pending with the save confirmed, is landed; anything else is not.

import { verificationOf } from "./approval";
import type { AgentApply } from "./loop";
import { applyEvidence } from "./outcome";
import { redactSecrets } from "./problems";
import type { AgentRun } from "./provenance";
import type { AgentRunState } from "./state";
import type { ToolAnswer } from "./tools";

export const statusOf = (a: ToolAnswer) => (typeof a.body.status === "string" ? a.body.status : null);

export function applyRecordOf(
  state: AgentRunState, modelId: string, step: number, args: Record<string, unknown>, answer: ToolAnswer, agentRun: AgentRun,
): AgentApply {
  const b = answer.body;
  const status = redactSecrets(statusOf(answer) ?? (answer.isError ? "error" : "unknown"));
  // The apply ledger enters rendering only after the edit was saved.
  const landed = !answer.isError && (status === "saved" || (status === "pending" && (b.waiting_for === "rendering" || b.save_confirmed === true)));
  const decision = state.decisions.at(-1);
  const approvedBy = landed && decision?.decision.approved ? `${decision.mode}:${decision.decision.by}` : null;
  const revision = typeof b.revision === "number" ? b.revision : typeof b.saved_revision === "number" ? b.saved_revision : null;
  return {
    step, modelId: typeof args.model_id === "string" ? args.model_id : modelId, status, landed, revision,
    message: typeof b.message === "string" ? redactSecrets(b.message) : null, approvedBy,
    verdict: verificationOf(b)?.verdict ?? null, evidence: landed ? applyEvidence(args, b) : null, agentRun,
  };
}

export function applyLine(a: AgentApply): string {
  if (!a.landed) return `apply: ${a.status}${a.message ? `: ${a.message}` : ""}`;
  return `apply: saved${a.revision !== null ? ` at Rev ${a.revision}` : ""}${a.approvedBy ? ` (approved by ${a.approvedBy})` : ""}${a.verdict ? `, verdict ${a.verdict}` : ""}`;
}
