// SPDX-License-Identifier: Apache-2.0
import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { listFolder } from "@permitzip/bim-object-store/list-folder";
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import { canonicalJson, parseBranchModelId, type ModelState } from "@permitzip/bim-kernel";
import { openRecordEvidenceRow, recordEvidenceRows, type RecordEvidenceRow } from "@permitzip/bim-script";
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

export interface WorkbookRegistration {
  readonly registration: string;
  readonly storedAt: string;
  readonly citation?: { readonly recordId: string; readonly index: number; readonly where: string };
}

function location(scope: string) {
  const branch = parseBranchModelId(scope);
  const base = branch?.baseModelId ?? scope;
  if (!/^[a-z0-9-]+$/.test(base)) throw new WorkbookRefusal("Invalid workbook scope.");
  // Preserve case even on a case-insensitive disk. No branch token can alias Main.
  const folder = branch ? "copy-" + Buffer.from(branch.branchId).toString("hex") : "main";
  return { base, folder: "models/" + base + "/" + folder };
}

/** Only the server constructs citations, from the outside-reader projection of the saved head. */
function binding(citation: WorkbookCitation) {
  const { scope, row } = citation;
  const { base, folder } = location(scope);
  if (row.locator.kind !== "worksheet_cells" || row.reading !== "direct") {
    throw new WorkbookRefusal("Select a directly cited workbook range.");
  }
  // An editable locator, a filename or possession of a hash never grants access.
  // Bind the row too, so another citation cannot expand the range admitted by the owner.
  const id = createHash("sha384").update(canonicalJson(citation)).digest("hex");
  return { legacy: `models/${base}/${id}.source`, id, folder };
}

async function selectedCells(row: RecordEvidenceRow, bytes: Uint8Array) {
  if (!bytes.length || bytes.length > MAX_BYTES) throw new WorkbookRefusal("Choose a workbook up to 16 MiB.");
  const opened = await openRecordEvidenceRow(row, bytes, { worksheetCells: readXlsxCells });
  if (opened.opened !== "exact" || !opened.cells) throw new WorkbookRefusal("This workbook does not match the saved citation or its range could not be read.");
  return opened.cells;
}

// Only compare against the current audience projection. Never recover historical labels
// or workbook contents from an inactive registration.
function currentCitations(scope: string, model: ModelState) {
  const active = new Map<string, NonNullable<WorkbookRegistration["citation"]>>();
  for (const [recordId, element] of Object.entries(model.elements)) {
    if ("deleted" in element && element.deleted) continue;
    recordEvidenceRows(model, recordId).forEach((row, index) => {
      if (row.reading !== "direct" || row.locator.kind !== "worksheet_cells") return;
      const { id } = binding({ scope, recordId, index, row });
      active.set(id, { recordId, index, where: row.where });
    });
  }
  return active;
}

const REGISTRATION = /^([a-f0-9]{96})\.([a-f0-9]{32})$/;
type ManagerHead = () => Promise<ModelState | null>;

/** One atomic object per admission. The bounded header is stored with its original bytes. */
export function workbookRegistry(store: ObjectStore) {
  const header = (id: string, digest: string, size: number) => Buffer.from(JSON.stringify({ id, digest, size, type: XLSX_TYPE }) + "\n");
  async function requireAccess(check: () => Promise<boolean>) {
    if (!await check()) throw new WorkbookRefusal("Access or the saved revision changed. Reopen this record.");
  }
  async function inventory(scope: string) {
    const { folder } = location(scope);
    const { objects } = valueOrThrow(await listFolder(store, folder));
    return objects.flatMap(({ name, key, modifiedAt }) => {
      if (!name.endsWith(".source") || key !== folder + "/" + name) return [];
      const registration = name.slice(0, -7);
      const match = REGISTRATION.exec(registration);
      return match ? [{ key, registration: match[2]!, id: match[1]!, storedAt: modifiedAt }] : [];
    });
  }

  async function lookup(citation: WorkbookCitation) {
    const { legacy, id } = binding(citation);
    const matches = (await inventory(citation.scope)).filter(item => item.id === id);
    // Original-format files have no provable scope outside an exact current citation.
    if (valueOrThrow(await store.head(legacy))) {
      if (matches.length) throw new WorkbookRefusal("Conflicting registrations.");
      return legacy;
    }
    if (matches.length > 1) throw new WorkbookRefusal("Conflicting registrations.");
    return matches[0]?.key;
  }

  async function managerHead(read: ManagerHead) {
    const model = await read();
    if (!model) throw new WorkbookRefusal("Access or the saved revision changed.");
    return model;
  }

  // This host has one registry. Serialize mutations so a stale request cannot
  // remove a replacement or create two entries for the same admission.
  const pending = new Map<string, Promise<void>>();
  async function mutate(scope: string, fn: () => Promise<void>) {
    const previous = pending.get(scope) ?? Promise.resolve();
    const next = previous.then(fn);
    const settled = next.catch(() => {});
    pending.set(scope, settled);
    try { await next; } finally { if (pending.get(scope) === settled) pending.delete(scope); }
  }

  return {
    async list(scope: string, read: ManagerHead): Promise<WorkbookRegistration[]> {
      await managerHead(read);
      const items = await inventory(scope);
      const active = currentCitations(scope, await managerHead(read));
      return items.map(({ registration, storedAt, id }) => {
        const citation = active.get(id);
        return { registration, storedAt, ...(citation ? { citation } : {}) };
      });
    },
    async removeInactive(scope: string, registration: string, read: ManagerHead) {
      return mutate(scope, async () => {
        await managerHead(read);
        const item = (await inventory(scope)).find(entry => entry.registration === registration);
        if (!item || currentCitations(scope, await managerHead(read)).has(item.id)) {
          throw new WorkbookRefusal("No matching inactive registration. Refresh the list.");
        }
        valueOrThrow(await store.delete(item.key));
      });
    },
    async register(citation: WorkbookCitation, bytes: Uint8Array, canManage: () => Promise<boolean>) {
      const { folder, id } = binding(citation);
      await requireAccess(canManage);
      const original = Buffer.from(bytes);
      await selectedCells(citation.row, original);
      const object = Buffer.concat([header(id, citation.row.digest, original.length), original]);
      await requireAccess(canManage);
      return mutate(citation.scope, async () => {
        const existing = await lookup(citation);
        const key = existing ?? folder + "/" + id + "." + randomBytes(16).toString("hex") + ".source";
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
      });
    },
    async open(citation: WorkbookCitation, canRead: () => Promise<boolean>): Promise<WorkbookCells> {
      const { id } = binding(citation);
      await requireAccess(canRead);
      const key = await lookup(citation);
      if (!key) throw new WorkbookRefusal("The exact workbook is unavailable for this citation.");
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
      await requireAccess(canManage);
      return mutate(citation.scope, async () => {
        const key = await lookup(citation);
        await requireAccess(canManage);
        if (key) valueOrThrow(await store.delete(key));
      });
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
