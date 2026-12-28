/**
 * Prints what a visual QC run did not look at (#3523), and adds it to the run's report.
 *
 *   node --import tsx tools/ui/qc-coverage/cli.ts run.json
 *   node --import tsx tools/ui/qc-coverage/cli.ts run.json --report report.json --out report-with-coverage.json
 *   node --import tsx tools/ui/qc-coverage/cli.ts run.json --require-full
 *
 * `--report` reads a QC report (any JSON object with a `findings` list) and writes it to `--out` with a
 * `coverage` section next to `findings`. Absence checks in its `results` list that passed on a region
 * not fully seen are written as `unknown`.
 *
 * Exit codes: 0 read (coverage only warns), 1 with `--require-full` when a region was not fully seen
 * or a check did not run, 2 a file could not be read.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as z from "zod";
import { computeCoverage, formatCoverage, gradeByCoverage, readRun, withCoverage, type CheckResult } from "./coverage";

const resultSchema: z.ZodType<CheckResult> = z.looseObject({
  check: z.string(),
  kind: z.enum(["absence", "presence", "measure"]),
  region: z.string().optional(),
  result: z.enum(["pass", "fail", "unknown"]),
  message: z.string().optional(),
});
const reportSchema = z.looseObject({ findings: z.array(z.unknown()), results: z.array(resultSchema).optional() });

export interface CliOptions {
  readonly run: string;
  readonly report?: string;
  readonly out?: string;
  readonly requireFull?: boolean;
}

/** Parses the arguments, or says what is wrong with them. */
export function parseArgs(args: readonly string[]): CliOptions | string {
  let run: string | undefined, report: string | undefined, out: string | undefined, requireFull = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--report") report = args[++i];
    else if (arg === "--out") out = args[++i];
    else if (arg === "--require-full") requireFull = true;
    else if (arg !== undefined && !arg.startsWith("--") && run === undefined) run = arg;
    else return `Unknown argument ${arg ?? ""}.`;
  }
  if (!run) return "Give the run record: cli.ts run.json [--report report.json --out out.json] [--require-full].";
  if ((report === undefined) !== (out === undefined)) return "--report and --out go together.";
  return { run, ...(report ? { report } : {}), ...(out ? { out } : {}), requireFull };
}

async function readText(file: string): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  try {
    return { ok: true, text: await readFile(file, "utf8") };
  } catch (error) {
    return { ok: false, reason: `${path.basename(file)} could not be read: ${(error as Error).message}` };
  }
}

/** Runs the command and returns what to print and the exit code. Never throws for a bad file. */
export async function runCli(options: CliOptions): Promise<{ lines: string[]; code: 0 | 1 | 2 }> {
  const runText = await readText(options.run);
  if (!runText.ok) return { lines: [`UNREADABLE ${runText.reason}`], code: 2 };
  const read = readRun(runText.text, path.basename(options.run));
  if (!read.ok) return { lines: [`UNREADABLE ${read.reason}`], code: 2 };
  const coverage = computeCoverage(read.run);
  const lines = formatCoverage(coverage);

  if (options.report && options.out) {
    const reportText = await readText(options.report);
    if (!reportText.ok) return { lines: [...lines, `UNREADABLE ${reportText.reason}`], code: 2 };
    let raw: unknown;
    try {
      raw = JSON.parse(reportText.text);
    } catch (error) {
      return { lines: [...lines, `UNREADABLE ${path.basename(options.report)} is not JSON: ${(error as Error).message}`], code: 2 };
    }
    const parsed = reportSchema.safeParse(raw);
    if (!parsed.success) return { lines: [...lines, `UNREADABLE ${path.basename(options.report)} is not a QC report with a findings list.`], code: 2 };
    const graded = parsed.data.results ? { ...parsed.data, results: gradeByCoverage(parsed.data.results, coverage) } : parsed.data;
    await writeFile(options.out, `${JSON.stringify(withCoverage(graded, coverage), null, 2)}\n`);
    const unknown = graded.results?.filter((r, i) => r.result === "unknown" && parsed.data.results?.[i]?.result !== "unknown").length ?? 0;
    if (unknown > 0) lines.push(`${unknown} absence check${unknown === 1 ? "" : "s"} changed from pass to unknown.`);
    lines.push(`Wrote ${path.basename(options.out)}.`);
  }
  const complete = coverage.fullyChecked === coverage.total && coverage.total > 0 && coverage.notRun.length === 0;
  return { lines, code: options.requireFull && !complete ? 1 : 0 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = parseArgs(process.argv.slice(2));
  if (typeof options === "string") {
    console.error(options);
    process.exitCode = 2;
  } else {
    runCli(options).then(({ lines, code }) => {
      for (const line of lines) console.log(line);
      process.exitCode = code;
    }).catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 2;
    });
  }
}
