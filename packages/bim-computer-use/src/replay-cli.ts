// SPDX-License-Identifier: Apache-2.0
//
// node --import tsx packages/bim-computer-use/src/replay-cli.ts --trace <session folder> [--trace <another>] [--shift-ms 600000] [--json]
//
// Replays saved traces through the current policy offline (#3520). Reads only; sends nothing and writes nothing.
// Exit codes: 0 every step decides the same (tightenings are listed, not failed), 1 the current policy would allow a
// step that was refused, 2 something could not be replayed, 3 the command could not run.

import { existsSync } from "node:fs";
import path from "node:path";
import { replayExitCode, replayTraceDir, type ReplayChange, type ReplayReport } from "./replay";
import { TRACE_FILE } from "./trace";

const USAGE = "usage: --trace <session folder> [--trace <another>] [--shift-ms <milliseconds>] [--json]";
const DAY_MS = 24 * 60 * 60_000;

const line = (change: ReplayChange): string =>
  `  seq ${change.seq} ${change.action} at ${change.elapsedMs} ms: was ${change.was}, now ${change.now}` +
  (change.target?.marker ? ` (target marker ${change.target.marker})` : "");

function print(dir: string, report: ReplayReport): void {
  console.log(`trace: ${dir}`);
  const digest = report.policy.digestMatches ? "same digest" : `digest recorded ${report.policy.recordedDigest ?? "none"}, rebuilt ${report.policy.currentDigest ?? "none"}`;
  console.log(`policy: ${digest}`);
  console.log(`steps: ${report.steps}; same: ${report.same}`);
  for (const change of report.loosened) {
    console.log(`LOOSENED${change.approvalControl ? " ON AN APPROVAL CONTROL" : ""}:`);
    console.log(line(change));
  }
  if (report.tightened.length) console.log("tightened (review):");
  for (const change of report.tightened) console.log(line(change));
  if (report.reasonChanged.length) console.log("refused for a different reason:");
  for (const change of report.reasonChanged) console.log(line(change));
  for (const item of report.notReplayed) console.log(`not replayed${item.seq === null ? "" : ` (seq ${item.seq})`}: ${item.why}`);
  console.log(`outcome: ${report.outcome}`);
}

function main(args: readonly string[]): number {
  const dirs: string[] = [];
  let shiftMs = 0;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--trace" && args[i + 1]) dirs.push(args[++i] ?? "");
    else if (arg === "--shift-ms" && args[i + 1]) shiftMs = Number(args[++i]);
    else if (arg === "--json") json = true;
    else {
      console.error(USAGE);
      return 3;
    }
  }
  if (!dirs.length) {
    console.error(USAGE);
    return 3;
  }
  if (!Number.isInteger(shiftMs) || Math.abs(shiftMs) > DAY_MS) {
    console.error("refused: --shift-ms is whole milliseconds, at most one day either way");
    return 3;
  }
  let worst = 0;
  const reports: Array<{ trace: string; report: ReplayReport }> = [];
  for (const dir of dirs) {
    if (!existsSync(path.join(dir, TRACE_FILE))) {
      console.error(`refused: no ${TRACE_FILE} in ${dir}`);
      return 3;
    }
    const report = replayTraceDir(dir, { shiftMs });
    reports.push({ trace: dir, report });
    // A loosening outranks an incomplete replay: it is the one thing that must not be missed.
    const code = replayExitCode(report.outcome);
    worst = worst === 1 || code === 1 ? 1 : Math.max(worst, code);
  }
  if (json) console.log(JSON.stringify(reports, null, 2));
  else for (const { trace, report } of reports) print(trace, report);
  return worst;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error: unknown) {
  console.error(`the replay failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 3;
}
