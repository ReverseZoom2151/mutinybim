import { resolve } from "node:path";
import { readStyledGanttLayout, reviewStyledGantt } from "@permitzip/bim-kernel/schedules";
import type { MutinyIo } from "./cli";
import { readXlsxGanttEvidence } from "./xlsx-gantt-workbook";

export const STYLED_GANTT_USAGE = "schedule gantt <file.xlsx> --layout <file.json> [--out <review.json>] [--evidence <cells.json>] [--json]";
const PDF_GANTT_USAGE = "schedule gantt <file.pdf> --layout <anchors.json> [--out <review.json>] [--json]";

type GanttIo = Pick<MutinyIo, "readFileIfExists" | "writeFile" | "stdout" | "stderr">;

const encode = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);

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
  const pdf = /\.pdf$/i.test(positional[0] ?? "");
  if (positional.length !== 1 || !layout || (!pdf && !/\.xlsx$/i.test(positional[0]!))) throw new Error(`Usage: mutiny ${STYLED_GANTT_USAGE}\n       mutiny ${PDF_GANTT_USAGE}`);
  if (pdf && flags.has("--evidence")) throw new Error("The PDF layout already contains the manual anchors. Use --out for the reviewed evidence.");
  return { input: positional[0]!, pdf, layout, report: flags.get("--out"), evidence: flags.get("--evidence"), json: flags.has("--json") };
}

/** Review workbooks or reopen a manually anchored PDF. Never write either input. */
export async function runStyledGanttCommand(args: readonly string[], io: GanttIo): Promise<number> {
  try {
    const paths = parseArgs(args);
    const [sourceBytes, layoutBytes] = await Promise.all([io.readFileIfExists(paths.input), io.readFileIfExists(paths.layout)]);
    if (!sourceBytes) throw new Error(`There is no ${paths.pdf ? "PDF" : "workbook"} ${paths.input}.`);
    if (!layoutBytes) throw new Error(`There is no layout ${paths.layout}.`);
    if (layoutBytes.length > 1024 * 1024) throw new Error("The Gantt layout exceeds 1 MiB.");
    const workbookReview = () => {
      const layout = readStyledGanttLayout(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(layoutBytes)));
      const evidence = readXlsxGanttEvidence(sourceBytes, layout);
      return { evidence, review: reviewStyledGantt(evidence, layout) };
    };
    const { review, evidence } = paths.pdf
      ? { review: await (await import("./pdf-gantt-review")).reviewPdfGanttBytes(sourceBytes, layoutBytes), evidence: undefined }
      : workbookReview();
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
    else if ("verification" in review) {
      const intervals = review.rows.filter((row) => row.planned).length;
      io.stdout(`Wrote ${paths.report} with ${intervals} confirmed intervals across ${review.rows.length} rows.\n`);
    } else {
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
