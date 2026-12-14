// SPDX-License-Identifier: Apache-2.0
import {
  documentEvidenceOf, documentLocatorWords, isDeterminationRecord, matchesContentDigest, resolvePinnedDocumentEvidence,
  type DocumentEvidenceAnchor, type EvidenceDocumentSource, type ModelState,
} from "@permitzip/bim-kernel";

/**
 * The exact pages, image regions and worksheet cells a saved record cites,
 * each beside the value it supports. Reading the list opens no file. A host
 * that holds the original bytes opens a source with `openRecordEvidence`,
 * which uses it only when its bytes match the digest the record pinned.
 */

/** One cited source of a record. Competing values stay on separate rows. */
export interface RecordEvidenceRow {
  readonly assetRef: string;
  /** The content digest the record pinned for the source's exact bytes. */
  readonly digest: string;
  /** The cited place in plain words: `Page 2`, `Clearances!B3`, `Image · region …`. */
  readonly where: string;
  readonly locator: DocumentEvidenceAnchor["locator"];
  readonly reading: DocumentEvidenceAnchor["reading"];
  /** The figure this source backs: a decision input (`key = value unit`) or the record itself. */
  readonly supports: string;
}

const valueWords = (value: unknown, unit?: unknown) => `${String(value)}${typeof unit === "string" && unit ? ` ${unit}` : ""}`;

/** Every exact anchor a record cites, in record order. An unknown or deleted record is refused, not answered with nothing. */
export function recordEvidenceRows(model: ModelState, recordId: string): RecordEvidenceRow[] {
  const el = model.elements[recordId];
  if (!el || ("deleted" in el && el.deleted)) throw new Error(`There is no record ${recordId} in this model.`);
  const rows: RecordEvidenceRow[] = [];
  const add = (raw: unknown, supports: string) => {
    const anchor = documentEvidenceOf(raw);
    if (anchor) {
      rows.push({ assetRef: anchor.assetRef, digest: anchor.digest, where: documentLocatorWords(anchor), locator: anchor.locator, reading: anchor.reading, supports });
    }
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

/** File readers a host supplies to open a source it holds. Neither is called before the bytes match the pin. */
export interface RecordEvidenceReaders {
  /** How many pages the PDF has. */
  readonly pdfPageCount?: (bytes: Uint8Array, page: number) => Promise<number>;
  /** The values in one cell rectangle of a named worksheet, read from the exact bytes given. */
  readonly worksheetCells?: (bytes: Uint8Array, sheet: string, range: string) => Readonly<Record<string, unknown>>;
}

export interface OpenedRecordEvidence extends RecordEvidenceRow {
  readonly opened: "not-requested" | "exact" | "refused";
  readonly message?: string;
  readonly pageCount?: number;
  readonly cells?: Readonly<Record<string, unknown>>;
}

const NOT_PINNED = "This file is not the exact version the record pinned. Find the pinned original; a newer file does not count.";

export async function openRecordEvidenceRow(row: RecordEvidenceRow, bytes: Uint8Array, readers: RecordEvidenceReaders): Promise<Pick<OpenedRecordEvidence, "opened" | "message" | "pageCount" | "cells">> {
  const refused = (message: string) => ({ opened: "refused" as const, message });
  if (!await matchesContentDigest(bytes, row.digest)) return refused(NOT_PINNED);
  const anchor: DocumentEvidenceAnchor = { assetRef: row.assetRef, digest: row.digest, reading: row.reading, locator: row.locator };
  const loc = row.locator;
  try {
    if (loc.kind === "pdf_page") {
      if (!readers.pdfPageCount) return refused("This host can't read PDF pages.");
      const pages = await readers.pdfPageCount(bytes, loc.page);
      const source: EvidenceDocumentSource = { assetRef: row.assetRef, bytes, kind: "pdf", pages };
      await resolvePinnedDocumentEvidence(anchor, source);
      return { opened: "exact", pageCount: pages };
    }
    if (loc.kind === "image_region") {
      await resolvePinnedDocumentEvidence(anchor, { assetRef: row.assetRef, bytes, kind: "image" });
      return { opened: "exact" };
    }
    if (!readers.worksheetCells) return refused("This host can't read worksheet cells.");
    const cells = readers.worksheetCells(bytes, loc.sheet, loc.range);
    await resolvePinnedDocumentEvidence(anchor, { assetRef: row.assetRef, bytes, kind: "worksheet", sheets: [{ name: loc.sheet, rows: 1_048_576, columns: 16_384 }] });
    return { opened: "exact", cells };
  } catch (error) {
    return refused(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Open the cited sources a host supplied, by asset reference, only from bytes
 * that match the pinned digest. An unsupplied asset is listed, never guessed;
 * a different or newer file is refused and its contents are not returned.
 */
export async function openRecordEvidence(
  model: ModelState,
  recordId: string,
  assets: ReadonlyMap<string, Uint8Array>,
  readers: RecordEvidenceReaders = {},
): Promise<OpenedRecordEvidence[]> {
  const out: OpenedRecordEvidence[] = [];
  for (const row of recordEvidenceRows(model, recordId)) {
    const bytes = assets.get(row.assetRef);
    out.push({ ...row, ...(bytes ? await openRecordEvidenceRow(row, bytes, readers) : { opened: "not-requested" as const }) });
  }
  return out;
}
