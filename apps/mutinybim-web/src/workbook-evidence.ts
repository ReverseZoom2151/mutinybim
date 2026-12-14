// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import { canonicalJson, parseBranchModelId } from "@permitzip/bim-kernel";
import { openRecordEvidenceRow, type RecordEvidenceRow } from "@permitzip/bim-script";
import { readXlsxCells } from "@permitzip/bim-sheets/xlsx-read";

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const MAX_BYTES = 16 * 1024 * 1024;
export class WorkbookRefusal extends Error {}

export interface WorkbookCitation {
  readonly scope: string;
  readonly recordId: string;
  readonly index: number;
  readonly row: RecordEvidenceRow;
}

export type WorkbookCells = Readonly<Record<string, unknown>>;

/** Only the server constructs citations, from the outside-reader projection of the saved head. */
function binding(citation: WorkbookCitation) {
  const { scope, row } = citation;
  const base = parseBranchModelId(scope)?.baseModelId ?? scope;
  if (!/^[a-z0-9-]+$/.test(base) || row.locator.kind !== "worksheet_cells" || row.reading !== "direct") {
    throw new WorkbookRefusal("Select a directly cited workbook range.");
  }
  // An editable locator, a filename or possession of a hash never grants access.
  // Bind the row too, so another citation cannot expand the range admitted by the owner.
  const id = createHash("sha384").update(canonicalJson(citation)).digest("hex");
  return { key: `models/${base}/${id}.source`, id };
}

async function selectedCells(row: RecordEvidenceRow, bytes: Uint8Array) {
  if (!bytes.length || bytes.length > MAX_BYTES) throw new WorkbookRefusal("Choose a workbook up to 16 MiB.");
  const opened = await openRecordEvidenceRow(row, bytes, { worksheetCells: readXlsxCells });
  if (opened.opened !== "exact" || !opened.cells) throw new WorkbookRefusal("This workbook does not match the saved citation or its range could not be read.");
  return opened.cells;
}

/** One atomic object per admission. The bounded header is stored with its original bytes. */
export function workbookRegistry(store: ObjectStore) {
  const header = (id: string, digest: string, size: number) => Buffer.from(JSON.stringify({ id, digest, size, type: XLSX_TYPE }) + "\n");
  async function requireAccess(check: () => Promise<boolean>) {
    if (!await check()) throw new WorkbookRefusal("Access or the saved revision changed. Reopen this record.");
  }
  return {
    async register(citation: WorkbookCitation, bytes: Uint8Array, canManage: () => Promise<boolean>) {
      const { key, id } = binding(citation);
      await requireAccess(canManage);
      const original = Buffer.from(bytes);
      await selectedCells(citation.row, original);
      const object = Buffer.concat([header(id, citation.row.digest, original.length), original]);
      await requireAccess(canManage);
      const result = valueOrThrow(await store.put(key, object, { ifAbsent: true, contentType: "application/octet-stream" }));
      if (result.existed) {
        const previous = valueOrThrow(await store.getBytes(key, { maxBytes: MAX_BYTES + 1024 }));
        if (!previous || !object.equals(previous)) throw new WorkbookRefusal("A different source is registered. Remove the old binding first.");
      }
      if (!await canManage()) {
        if (!result.existed) valueOrThrow(await store.delete(key));
        throw new WorkbookRefusal("Access or the saved revision changed.");
      }
    },
    async open(citation: WorkbookCitation, canRead: () => Promise<boolean>): Promise<WorkbookCells> {
      const { key, id } = binding(citation);
      await requireAccess(canRead);
      const stored = valueOrThrow(await store.getBytes(key, { maxBytes: MAX_BYTES + 1024 }));
      const start = stored ? stored.indexOf(10) + 1 : 0;
      if (!stored || !start || start > 1024 || !header(id, citation.row.digest, stored.length - start).equals(stored.subarray(0, start))) {
        throw new WorkbookRefusal("The exact workbook is unavailable for this citation.");
      }
      await requireAccess(canRead);
      const cells = await selectedCells(citation.row, stored.subarray(start));
      if (!valueOrThrow(await store.head(key))) throw new WorkbookRefusal("The source was removed.");
      await requireAccess(canRead);
      return cells;
    },
    async remove(citation: WorkbookCitation, canManage: () => Promise<boolean>) {
      const { key } = binding(citation);
      await requireAccess(canManage);
      valueOrThrow(await store.delete(key));
    },
    async removeModel(baseId: string) {
      if (!/^[a-z0-9-]+$/.test(baseId)) throw new Error("Invalid model ID");
      valueOrThrow(await store.deletePrefix(`models/${baseId}`));
    },
  };
}

/** A same-origin explicit file selection. Never accept URLs, local paths or remote file IDs. */
export async function readWorkbookUpload(req: IncomingMessage): Promise<Uint8Array> {
  const type = req.headers["content-type"] ?? "";
  const invalid = () => new WorkbookRefusal("Select one .xlsx workbook up to 16 MiB.");
  if (!/^multipart\/form-data;/i.test(type)) throw invalid();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES + 8192) throw invalid();
    chunks.push(chunk);
  }
  const body = new Response(new Uint8Array(Buffer.concat(chunks)), { headers: { "content-type": type } });
  const form = await body.formData().catch(() => { throw invalid(); });
  const file = form.get("workbook");
  if (Array.from(form.keys()).length !== 1 || !file || typeof file === "string" ||
      !/\.xlsx$/i.test(file.name) || file.type !== XLSX_TYPE || !file.size || file.size > MAX_BYTES) throw invalid();
  return new Uint8Array(await file.arrayBuffer());
}
