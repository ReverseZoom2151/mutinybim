// SPDX-License-Identifier: Apache-2.0
//
// @permitzip/bim-computer-use (private): the shared base for screen work in MutinyBIM (#3449), slice 1. A read-only
// browser driver over the Chrome DevTools Protocol, looks with one-use capture ids, a policy checked outside any
// model, a redacted size-capped trace in a private folder, and the light and dark visual QC run (#3447).
// Layer 6, beside bim-agent. Adds no MCP tool; bim-mcp and the kernel never import it.

export { absent, known, saidYes, STOP_REASONS, unknown, type CheckStatus, type Completeness, type Evidence, type StopReason } from "./evidence";
export { REFUSAL_CODES, RefusedError, refuse, type Effect, type Refusal, type RefusalCode } from "./refusal";
export {
  AGENT_METHODS, checkDevToolsSocket, checkMethod, checkNavigation, checkPageUrl, devToolsSocketFromFile, FORBIDDEN_FLAGS, forbiddenFlagsIn,
  isLoopbackHostname, LAUNCH_FLAGS, launchArgs, normalizeAllowedHost, onCertificateError, onDownload, onNewTarget, RUNNER_METHODS,
} from "./guards";
export { ACTIONS, checkAction, createPolicy, DEFAULT_LIMITS, READ_ONLY_ACTIONS, type ActionName, type Mode, type Policy, type PolicyLimits } from "./policy";
export { CaptureRegistry, type CaptureFrame, type CaptureId } from "./capture";
export { redactTraceRecord, redactUrl, scrubSecrets } from "./redact";
export { createPrivateFolder, sddlIsPrivate } from "./private-folder";
export { DEFAULT_BUDGET, readBlob, readTrace, sha384, TRACE_FILE, TRACE_VERSION, TraceWriter, traceLine, type TraceBudget, type TraceLine } from "./trace";
export { findBrowser, type AxNode, type AxTree, type Observation } from "./cdp/browser";
export { checkColourSource, checkControlContrast, checkPaper, checkUnnamedControls, contrastRatio, type CheckResult } from "./qc/checks";
export { overallOutcome, qcReport, type QcReport } from "./qc/report";
export { qcTarget, runQc, type QcOptions, type QcRun } from "./qc/runner";
export { checkStep, INTEGRITY_FLAGS, isCheckpoint, judgeSetup, progressCounts, PROGRESS_VERSION, resumeFrom, runScreenTask, STEP_VERDICTS, stepCheck, type Integrity, type ProgressCounts, type ResumePoint, type ScreenTask, type ScreenTaskResult, type SetupOutcome, type StepCheck, type StepCheckInput, type StepClaim, type StepOutput, type StepVerdict } from "./progress";
