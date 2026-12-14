// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import { openRecordEvidence, type OpenedRecordEvidence, type RecordEvidenceReaders } from "@permitzip/bim-script";
import type { MutinyIo } from "./cli";
import { parseModelFile } from "./model-file";
import { readXlsxCells } from "./xlsx-gantt-workbook";

const help = `mutiny evidence
  evidence <model.json> <record-id> [--asset <asset-ref>=<file>]... [--json]

Lists every page, region or cell range a saved record cites, each beside the value it supports.
With --asset, opens that file only if its bytes are exactly the ones the record pinned, then checks
the page exists or prints the cited cells. A different or newer file is refused, never used instead.
Nothing is edited, copied or sent. Scripts read the same list with documents.recordEvidence.
`;

/** This host's file readers: PDF pages through bim-cad, worksheet cells straight from the .xlsx package. */
export const CLI_EVIDENCE_READERS: RecordEvidenceReaders = {
  pdfPageCount: async (bytes, page) => {
    const { parseVectorPdf } = await import("@permitzip/bim-cad");
    return (await parseVectorPdf(bytes, { page })).pageCount;
  },
  worksheetCells: readXlsxCells,
};

function line(row: OpenedRecordEvidence): string {
  const head = `${row.supports} — ${row.assetRef} · ${row.where}${row.reading === "ocr_pending" ? " · OCR not yet checked by a person" : ""}`;
  if (row.opened === "not-requested") return `${head}\n  not opened (pass --asset ${row.assetRef}=<file>)`;
  if (row.opened === "refused") return `${head}\n  refused: ${row.message}`;
  const cells = row.cells ? Object.entries(row.cells).map(([cell, v]) => `${cell} ${JSON.stringify(v)}`).join(", ") : "";
  return `${head}\n  exact bytes${row.pageCount ? `, page found in ${row.pageCount}` : ""}${cells ? `: ${cells}` : ""}`;
}

export async function runEvidenceOpen(args: readonly string[], io: MutinyIo): Promise<number> {
  if (!args.length || ["help", "-h", "--help"].includes(args[0]!)) { io.stdout(help); return 0; }
  const positional: string[] = [], assets = new Map<string, string>();
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--json") { json = true; continue; }
    if (a === "--asset") {
      const spec = args[++i] ?? "", eq = spec.indexOf("=");
      if (eq <= 0 || eq === spec.length - 1 || assets.has(spec.slice(0, eq))) throw new Error(help);
      assets.set(spec.slice(0, eq), spec.slice(eq + 1));
      continue;
    }
    if (a.startsWith("--")) throw new Error(help);
    positional.push(a);
  }
  const [modelPath, recordId] = positional;
  if (!modelPath || !recordId || positional.length !== 2) throw new Error(help);
  const model = parseModelFile(new TextDecoder("utf-8", { fatal: true }).decode(await io.readFile(resolve(modelPath))), modelPath);
  const bytes = new Map<string, Uint8Array>();
  for (const [ref, file] of assets) bytes.set(ref, await io.readFile(resolve(file)));
  const rows = await openRecordEvidence(model, recordId, bytes, CLI_EVIDENCE_READERS);
  io.stdout(json ? JSON.stringify({ recordId, modelRevision: model.revision, evidence: rows }, null, 2)
    : rows.length ? rows.map(line).join("\n") + "\n" : `${recordId} cites no page, region or cell.\n`);
  return rows.some((row) => row.opened === "refused") ? 1 : 0;
}
