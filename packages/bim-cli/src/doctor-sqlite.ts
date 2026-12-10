// SPDX-License-Identifier: Apache-2.0
export const SQLITE_HEADER_BYTES = 24;
export type SqliteWriteAccess = "permitted" | "denied" | "read_only" | "unknown";

export type SqliteFileProbe =
  | { readonly kind: "available"; readonly header: Uint8Array; readonly size: number; readonly writeAccess: SqliteWriteAccess }
  | { readonly kind: "missing" | "not_regular" | "denied" | "changed" | "unavailable" };

export type DoctorSqliteCheck =
  | { readonly id: "sqlite-file"; readonly status: "failed"; readonly reason: string; readonly message: string }
  | {
    readonly id: "sqlite-file"; readonly status: "ok"; readonly message: string;
    readonly evidence: { readonly format: "sqlite3_header"; readonly journalFormat: "rollback" | "wal";
      readonly pageSize: number; readonly mountMode: "read_only_reported" | "unknown";
      readonly writeAccess: SqliteWriteAccess; readonly assurance: "header_only" };
  };

const magic = new TextEncoder().encode("SQLite format 3\0");

export function isLocalSqliteFilename(file: string): boolean {
  if (!file || file.length > 4096 || file.trim() !== file || /[\u0000-\u001f]/u.test(file) ||
      /^[/\\]{2}/u.test(file) || !/\.(?:sqlite3?|db)$/iu.test(file)) return false;
  const noDrive = /^[A-Za-z]:[/\\]/u.test(file) ? file.slice(2) : file;
  // No URLs, connection URIs, NTFS streams, or drive-relative Windows paths.
  return !noDrive.includes(":");
}

function fail(reason: string, message: string): DoctorSqliteCheck {
  return { id: "sqlite-file", status: "failed", reason, message };
}

export async function inspectSqliteFile(
  file: string, probe: ((file: string, limit: number) => Promise<SqliteFileProbe>) | undefined,
): Promise<DoctorSqliteCheck> {
  if (!isLocalSqliteFilename(file))
    return fail("not_local_filename", "Give a plain local .sqlite, .sqlite3 or .db filename for an authorized offline copy. Database URLs and UNC paths are not supported.");
  if (!probe) return fail("host_unavailable", "This CLI host cannot inspect a bounded SQLite header without connecting to a database. No file was opened.");
  let fileInfo: SqliteFileProbe;
  try {
    fileInfo = await probe(file, SQLITE_HEADER_BYTES);
  } catch {
    return fail("unavailable", "The local file metadata could not be checked. Try a readable offline copy.");
  }
  switch (fileInfo.kind) {
    case "missing": return fail("missing", "No such saved file was found. Check the local filename.");
    case "not_regular": return fail("not_regular", "Choose a regular offline file, not a link, directory, device or pipe.");
    case "denied": return fail("denied", "The operating system did not allow the bounded read. Use an authorized readable copy.");
    case "changed": return fail("changed", "The selected file changed during the read. Use a stable offline copy.");
    case "unavailable": return fail("unavailable", "The local file metadata could not be checked. Try a readable offline copy.");
  }
  if (fileInfo.kind !== "available") return fail("unavailable", "This host did not report a bounded local file observation.");
  const { header, size, writeAccess } = fileInfo;
  if (header.length !== SQLITE_HEADER_BYTES || !magic.every((byte, i) => byte === header[i]))
    return fail("not_sqlite_header", "The supplied file does not have a complete SQLite 3 format header. Use a saved offline database file.");
  const rawPageSize = (header[16]! << 8) | header[17]!;
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  const writeVersion = header[18]!, readVersion = header[19]!;
  // SQLite file format: offsets 0–23. No schema page, record, WAL or journal is opened.
  if (!Number.isSafeInteger(size) || pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0 ||
      size < pageSize || size % pageSize !== 0 || pageSize - header[20]! < 480 ||
      header[21] !== 64 || header[22] !== 32 || header[23] !== 32)
    return fail("invalid_header", "The page layout in the SQLite header does not match this saved file. Ask for a complete offline copy.");
  if ((writeVersion !== 1 && writeVersion !== 2) || writeVersion !== readVersion)
    return fail("unsupported_header_mode", "The saved SQLite header uses an unsupported read or write format. The mount mode was not inferred from that format.");
  const journalFormat = writeVersion === 2 ? "wal" : "rollback";
  const mountMode = writeAccess === "read_only" ? "read_only_reported" : "unknown";
  const mountText = mountMode === "read_only_reported" ? " The operating system reported a read-only filesystem for the selected file."
    : writeAccess === "denied" ? " The operating system denied write access to this file; mount mode is unknown."
      : " Mount mode was not established; no write was attempted.";
  const journalText = journalFormat === "wal" ? " The header specifies WAL format; the WAL was not inspected." : "";
  return { id: "sqlite-file", status: "ok",
    message: "The saved file has a recognized SQLite 3 header. No database was opened, no table data or sidecars were read, and integrity was not checked." + journalText + mountText,
    evidence: { format: "sqlite3_header", journalFormat, pageSize, mountMode, writeAccess, assurance: "header_only" } };
}
