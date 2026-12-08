// SPDX-License-Identifier: Apache-2.0
import { resolve } from "node:path";
import {
  documentEvidenceOf, documentLocatorWords, isDeterminationRecord, matchesContentDigest, resolvePinnedDocumentEvidence,
  type DocumentEvidenceAnchor, type EvidenceDocumentSource, type ModelState,
} from "@permitzip/bim-kernel";
import type { MutinyIo } from "./cli";
import { parseModelFile } from "./model-file";
import { readXlsxCells } from "./xlsx-gantt-workbook";

const help = `mutiny evidence
  evidence <model.json> <record-id> [--asset <asset-ref>=<file>]... [--json]

Lists every page, region or cell range a saved record cites, each beside the value it supports.
With --asset, opens that file only if its bytes are exactly the ones the record pinned, then checks
the page exists or prints the cited cells. A different or newer file is refused, never used instead.
Nothing is edited, copied or sent.
`;

export interface OpenedEvidence {
  readonly assetRef: string;
  readonly digest: string;
  readonly where: string;
  readonly reading: "direct" | "ocr_pending";
  /** The figure this source backs: a decision input or the record itself. */
  readonly supports: string;
  readonly opened: "not-requested" | "exact" | "refused";
  readonly message?: string;
  readonly pageCount?: number;
  readonly cells?: Readonly<Record<string, unknown>>;
}

const valueWords = (value: unknown, unit?: unknown) => `${String(value)}${typeof unit === "string" && unit ? ` ${unit}` : ""}`;

/** Every exact anchor a record cites, in record order. Competing values stay on separate rows. */
export function recordEvidence(model: ModelState, recordId: string): { anchor: DocumentEvidenceAnchor; supports: string }[] {
  const el = model.elements[recordId];
  if (!el || ("deleted" in el && el.deleted)) throw new Error(`There is no record ${recordId} in this model.`);
  const rows: { anchor: DocumentEvidenceAnchor; supports: string }[] = [];
  const add = (raw: unknown, supports: string) => {
    const anchor = documentEvidenceOf(raw);
    if (anchor) rows.push({ anchor, supports });
  };
  if (isDeterminationRecord(el)) {
    const d = el.determination;
    for (const input of d.inputs) add(input.evidence, `${input.key} = ${valueWords(input.value, input.unit)}`);
    for (const raw of d.evidence ?? []) add(raw, `${d.key} = ${valueWords(d.value, d.unit)}`);
    return rows;
  }
  for (const body of Object.values(el as unknown as Record<string, unknown>)) {
    if (!body || typeof body !== "object" || Array.isArray(body)) continue;
    const evidence = (body as { evidence?: unknown }).evidence;
    if (Array.isArray(evidence)) for (const raw of evidence) add(raw, `record ${recordId}`);
  }
  return rows;
}

async function openOne(anchor: DocumentEvidenceAnchor, bytes: Uint8Array): Promise<Pick<OpenedEvidence, "opened" | "message" | "pageCount" | "cells">> {
  const refused = (message: string) => ({ opened: "refused" as const, message });
  if (!await matchesContentDigest(bytes, anchor.digest)) return refused("This file is not the exact version the record pinned. Find the pinned original; a newer file does not count.");
  const loc = anchor.locator;
  try {
    if (loc.kind === "pdf_page") {
      const { parseVectorPdf } = await import("@permitzip/bim-cad");
      const page = await parseVectorPdf(bytes, { page: loc.page });
      const source: EvidenceDocumentSource = { assetRef: anchor.assetRef, bytes, kind: "pdf", pages: page.pageCount };
      await resolvePinnedDocumentEvidence(anchor, source);
      return { opened: "exact", pageCount: page.pageCount };
    }
    if (loc.kind === "image_region") {
      await resolvePinnedDocumentEvidence(anchor, { assetRef: anchor.assetRef, bytes, kind: "image" });
      return { opened: "exact" };
    }
    const cells = readXlsxCells(bytes, loc.sheet, loc.range);
    await resolvePinnedDocumentEvidence(anchor, { assetRef: anchor.assetRef, bytes, kind: "worksheet", sheets: [{ name: loc.sheet, rows: 1_048_576, columns: 16_384 }] });
    return { opened: "exact", cells };
  } catch (error) {
    return refused(error instanceof Error ? error.message : String(error));
  }
}

/** Open the cited sources a caller supplied, by asset reference. Unsupplied assets are listed, not guessed. */
export async function openRecordEvidence(model: ModelState, recordId: string, assets: ReadonlyMap<string, Uint8Array>): Promise<OpenedEvidence[]> {
  const out: OpenedEvidence[] = [];
  for (const { anchor, supports } of recordEvidence(model, recordId)) {
    const bytes = assets.get(anchor.assetRef);
    const opened = bytes ? await openOne(anchor, bytes) : { opened: "not-requested" as const };
    out.push({ assetRef: anchor.assetRef, digest: anchor.digest, where: documentLocatorWords(anchor), reading: anchor.reading, supports, ...opened });
  }
  return out;
}

function line(row: OpenedEvidence): string {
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
  const rows = await openRecordEvidence(model, recordId, bytes);
  io.stdout(json ? JSON.stringify({ recordId, modelRevision: model.revision, evidence: rows }, null, 2)
    : rows.length ? rows.map(line).join("\n") + "\n" : `${recordId} cites no page, region or cell.\n`);
  return rows.some((row) => row.opened === "refused") ? 1 : 0;
}
