/**
 * Checks saved accessibility trees from the command line (#3524).
 *
 *   node --import tsx tools/ui/a11y-tree/cli.ts                 # the saved editor screens
 *   node --import tsx tools/ui/a11y-tree/cli.ts some-tree.json  # any saved tree
 *
 * Exit codes: 0 clean (warnings allowed), 1 at least one failing finding, 2 a file could not be read.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkTree, exitCode, formatFinding, readTree, type Finding } from "./check";

export const TREES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "trees");

/** Checks each file and returns what to print and the exit code. Never throws for a bad file. */
export async function checkFiles(files: readonly string[]): Promise<{ lines: string[]; code: 0 | 1 | 2 }> {
  const lines: string[] = [];
  const findings: Finding[] = [];
  let unreadable = 0;
  for (const file of files) {
    let content: string;
    try {
      content = await readFile(file, "utf8");
    } catch (error) {
      unreadable++;
      lines.push(`UNREADABLE ${file}: ${(error as Error).message}`);
      continue;
    }
    const read = readTree(content, path.basename(file));
    if (!read.ok) {
      unreadable++;
      lines.push(`UNREADABLE ${read.reason}`);
      continue;
    }
    const found = checkTree(read.tree, read.tree.screen ?? path.basename(file, ".json"));
    findings.push(...found);
    lines.push(...found.map(formatFinding));
  }
  const fails = findings.filter((f) => f.severity === "fail").length;
  lines.push(`${files.length} tree${files.length === 1 ? "" : "s"}: ${fails} failing, ${findings.length - fails} warning${findings.length - fails === 1 ? "" : "s"}, ${unreadable} unreadable.`);
  return { lines, code: exitCode(findings, unreadable) };
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.length > 0 ? args : (await readdir(TREES_DIR)).filter((name) => name.endsWith(".json")).sort().map((name) => path.join(TREES_DIR, name));
  const { lines, code } = await checkFiles(files);
  for (const line of lines) console.log(line);
  process.exitCode = code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  });
}
