import { resolve } from "node:path";
import { reviewStyledGantt, type StyledGanttLayout } from "@permitzip/bim-kernel/schedules";
import type { MutinyIo } from "./cli";
import { readXlsxGanttEvidence } from "./xlsx-gantt-workbook";

export const STYLED_GANTT_USAGE = "schedule gantt <file.xlsx> --layout <file.json> [--out <review.json>] [--evidence <cells.json>] [--json]";

type GanttIo = Pick<MutinyIo, "readFileIfExists" | "writeFile" | "stdout" | "stderr">;

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const encode = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);

function parseLayout(bytes: Uint8Array): StyledGanttLayout {
  if (bytes.length > 1024 * 1024) throw new Error("The Gantt layout exceeds 1 MiB.");
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!object(value) || typeof value.sheet !== "string" || typeof value.range !== "string" || typeof value.labelColumn !== "string"
    || typeof value.dateRow !== "number" || (value.period !== "week" && value.period !== "month") || !Array.isArray(value.legend)) {
    throw new Error("Supply a JSON layout with sheet, range, labelColumn, dateRow, period and a legend of RGB values with labels.");
  }
  const legend = value.legend.map((item: unknown) => {
    if (!object(item) || typeof item.rgb !== "string" || typeof item.label !== "string") throw new Error("Each legend entry needs an rgb string and a label string.");
    return { rgb: item.rgb, label: item.label };
  });
  const expected = new Set(["sheet", "range", "labelColumn", "dateRow", "period", "legend", "stageByRow"]);
  if (Object.keys(value).some((key) => !expected.has(key))) throw new Error("The Gantt layout has an unknown setting.");
  let stageByRow: Record<string, string> | undefined;
  if (value.stageByRow !== undefined) {
    if (!object(value.stageByRow)) throw new Error("Stage links must map selected row numbers to explicit stage IDs.");
    stageByRow = Object.fromEntries(Object.entries(value.stageByRow).map(([row, id]) => {
      if (typeof id !== "string") throw new Error("Stage links must map selected row numbers to explicit stage IDs.");
      return [row, id];
    }));
  }
  return { sheet: value.sheet, range: value.range, labelColumn: value.labelColumn, dateRow: value.dateRow, period: value.period, legend, ...(stageByRow ? { stageByRow } : {}) };
}

function parseArgs(args: readonly string[]) {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) { positional.push(arg); continue; }
    if (flags.has(arg)) throw new Error(`Name ${arg} only once.`);
    if (arg === "--json") { flags.set(arg, "true"); continue; }
    if (!["--layout", "--out", "--evidence"].includes(arg)) throw new Error(`Unknown Gantt option ${arg}.`);
    const next = args[++i];
    if (!next || next.startsWith("--")) throw new Error(`${arg} needs a file name.`);
    flags.set(arg, next);
  }
  const layout = flags.get("--layout");
  if (positional.length !== 1 || !layout || !/\.xlsx$/i.test(positional[0]!)) throw new Error(`Usage: mutiny ${STYLED_GANTT_USAGE}`);
  return { workbook: positional[0]!, layout, report: flags.get("--out"), evidence: flags.get("--evidence"), json: flags.has("--json") };
}

/** Host-only archive read. The report can be reviewed again from the plain cell evidence without opening any file in a script. */
export async function runStyledGanttCommand(args: readonly string[], io: GanttIo): Promise<number> {
  try {
    const paths = parseArgs(args);
    const [xlsxBytes, layoutBytes] = await Promise.all([io.readFileIfExists(paths.workbook), io.readFileIfExists(paths.layout)]);
    if (!xlsxBytes) throw new Error(`There is no workbook ${paths.workbook}.`);
    if (!layoutBytes) throw new Error(`There is no layout ${paths.layout}.`);
    const layout = parseLayout(layoutBytes);
    const evidence = readXlsxGanttEvidence(xlsxBytes, layout);
    const review = reviewStyledGantt(evidence, layout);
    const outputs = [[paths.report, review], [paths.evidence, evidence]] as const;
    const names = new Set<string>();
    for (const [path] of outputs) {
      if (path === undefined) continue;
      const absolute = resolve(path);
      const key = process.platform === "win32" ? absolute.toLowerCase() : absolute;
      if (names.has(key) || await io.readFileIfExists(path)) throw new Error(`Will not replace or reuse output file ${path}.`);
      names.add(key);
    }
    for (const [path, data] of outputs) if (path !== undefined) await io.writeFile(path, encode(data));
    if (paths.json || !paths.report) io.stdout(`${JSON.stringify(review, null, 2)}\n`);
    else {
      const bands = review.rows.reduce((total, row) => total + row.bands.length, 0);
      const unknown = review.rows.reduce((total, row) => total + row.periods.filter((cell) => cell.confidence === "unknown").length, 0);
      io.stdout(`Wrote ${paths.report} with ${bands} bands and ${unknown} unknown cells across ${review.rows.length} rows.\n`);
    }
    return 0;
  } catch (error) {
    io.stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
