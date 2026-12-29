// SPDX-License-Identifier: Apache-2.0
//
// node --import tsx packages/bim-computer-use/src/cli.ts qc --url http://127.0.0.1:3197/m/showcase-demo --sheet C-104
// node --import tsx packages/bim-computer-use/src/cli.ts preflight --url http://127.0.0.1:3197/m/showcase-demo [--json]
//
// qc exit codes: 0 every check passed, 1 a check failed, 2 something could not be checked, 3 the run could not finish
// or was refused. An unknown is never reported as a pass. qc runs preflight first and stops once, with its report, if
// a core check fails (#3521). preflight exit codes: 0 ok, 2 degraded, 3 failed.

import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { insideSourceTree } from "./paths";
import { policyInputFor, preflightLines, runPreflight, type PreflightReport } from "./preflight";
import { runQc } from "./qc/runner";

const USAGE = "usage: qc --url http://127.0.0.1:<port>/m/showcase-demo --sheet <number> [--width 1600,1024] [--parent <folder outside the source tree>]\n"
  + "       preflight --url http://127.0.0.1:<port>/m/showcase-demo [--parent <folder outside the source tree>] [--json]";

function argument(args: readonly string[], name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
}

async function preflight(url: string, parent: string | undefined, log: (line: string) => void): Promise<PreflightReport> {
  const report = await runPreflight({ policy: policyInputFor(url), ...(parent ? { traceFolder: { parent } } : {}) });
  for (const line of preflightLines(report)) log(line);
  return report;
}

async function main(args: readonly string[]): Promise<number> {
  if (args[0] === "preflight") {
    const url = argument(args, "url");
    if (!url) {
      console.error(USAGE);
      return 3;
    }
    const json = args.includes("--json");
    const report = await preflight(url, argument(args, "parent"), json ? () => undefined : (line) => console.log(line));
    if (json) console.log(JSON.stringify(report, null, 2));
    return { ok: 0, degraded: 2, failed: 3 }[report.status];
  }
  if (args[0] !== "qc") {
    console.error(USAGE);
    return 3;
  }
  const url = argument(args, "url");
  const sheet = argument(args, "sheet");
  if (!url || !sheet) {
    console.error(USAGE);
    return 3;
  }
  const parent = argument(args, "parent");
  if (insideSourceTree(parent ?? tmpdir())) {
    console.error("refused: the trace folder must be outside any source tree");
    return 3;
  }
  const widthArg = argument(args, "width");
  const widths = widthArg ? widthArg.split(",").map(Number) : undefined;
  if (widths && !widths.every((w) => Number.isInteger(w) && w >= 320 && w <= 3840)) {
    console.error("refused: widths are whole pixels between 320 and 3840");
    return 3;
  }
  const ready = await preflight(url, parent, (line) => console.log(line));
  if (ready.status === "failed") {
    console.error("refused: preflight failed; this machine cannot run screen work until the checks above pass");
    return 3;
  }
  const run = await runQc({ url, sheet, ...(widths ? { widths } : {}), ...(parent ? { parent } : {}), log: (line) => console.log(line) });
  if (run.refusal) {
    console.error(`refused: ${run.refusal.code}: ${run.refusal.detail}`);
    return 3;
  }
  const report = run.report;
  if (report) {
    for (const check of report.checks) {
      console.log(`${check.status.padEnd(7)} ${check.scheme.padEnd(5)} ${String(check.width).padStart(4)}px ${check.id}: ${check.summary}`);
      if (check.notRead) console.log(`        not read: ${check.notRead}`);
    }
    for (const item of report.notChecked) console.log(`not checked: ${item.what}: ${item.why}`);
    console.log(`page errors: ${report.pageErrors.length}; refusals: ${report.refusals.length}; captures: ${report.captures.length}`);
  }
  const file = run.dir && path.join(run.dir, "report.json");
  const saved = file && run.report && existsSync(file);
  console.log(`outcome: ${run.outcome}; report: ${saved ? file : "none"}`);
  if (!saved) return 3;
  return { pass: 0, fail: 1, unknown: 2, error: 3 }[run.outcome];
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
}, (error: unknown) => {
  console.error(`the run failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 3;
});
