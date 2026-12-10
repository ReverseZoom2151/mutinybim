/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runMutiny, type MutinyIo } from "../src/cli";
import type { DoctorSqliteCheck, SqliteFileProbe, SqliteWriteAccess } from "../src/doctor-sqlite";

const root = path.resolve(__dirname, "../../..");
const bin = path.resolve(__dirname, "../bin/mutiny.mjs");
const header = (pageSize = 4096, format = 1) => {
  const b = Buffer.alloc(24);
  b.write("SQLite format 3\0");
  b.writeUInt16BE(pageSize === 65536 ? 1 : pageSize, 16);
  b[18] = format; b[19] = format;
  b[21] = 64; b[22] = 32; b[23] = 32;
  return b;
};
const observed = (writeAccess: SqliteWriteAccess = "unknown", format = 1): SqliteFileProbe =>
  ({ kind: "available", header: header(4096, format), size: 8192, writeAccess });

function ioWith(result?: SqliteFileProbe | Error) {
  const stdout = jest.fn(), stderr = jest.fn(), readFile = jest.fn(), readFileIfExists = jest.fn(), writeFile = jest.fn();
  const probeSqliteFile = jest.fn(async (_file: string, _limit: number) => {
    if (result instanceof Error) throw result;
    return result ?? observed();
  });
  const io: MutinyIo = { repoRoot: root, readFile, readFileIfExists, writeFile, stdout, stderr,
    env: {}, ...(result === undefined ? {} : { probeSqliteFile }) };
  const answered = () => JSON.parse(stdout.mock.lastCall?.[0] ?? "{}").checks?.find((c: { id: string }) => c.id === "sqlite-file") as DoctorSqliteCheck;
  return { io, probeSqliteFile, answered };
}
const invoke = (file: string, io: MutinyIo) => runMutiny(["doctor", "--sqlite-file", file, "--json"], io);

it.each([
  ["read_only", "read_only_reported"], ["permitted", "unknown"], ["denied", "unknown"], ["unknown", "unknown"],
] as const)("reports %s as access evidence without inventing a writable mount", async (access, mountMode) => {
  const harness = ioWith(observed(access, 2));
  expect(await invoke("redaction-control.sqlite", harness.io)).toBe(0);
  expect(harness.answered()).toMatchObject({ status: "ok", evidence: { format: "sqlite3_header", writeAccess: access, mountMode,
    pageSize: 4096, journalFormat: "wal", assurance: "header_only" } });
  expect(harness.probeSqliteFile).toHaveBeenCalledWith("redaction-control.sqlite", 24);
  expect(harness.io.readFileIfExists).not.toHaveBeenCalled();
  expect(harness.io.readFile).not.toHaveBeenCalled();
  expect(harness.io.writeFile).not.toHaveBeenCalled();
  expect(JSON.stringify(harness.answered())).not.toContain("redaction-control");
});

it.each([
  { result: { kind: "missing" } as const, reason: "missing" },
  { result: { kind: "denied" } as const, reason: "denied" },
  { result: { kind: "changed" } as const, reason: "changed" },
  { result: { kind: "not_regular" } as const, reason: "not_regular" },
  { result: { kind: "available", header: new TextEncoder().encode("not a sqlite prefix"), size: 512, writeAccess: "unknown" } as const,
    reason: "not_sqlite_header" },
  { result: { kind: "available", header: header(4096), size: 1, writeAccess: "unknown" } as const, reason: "invalid_header" },
  { result: { kind: "available", header: header(4096, 9), size: 4096, writeAccess: "unknown" } as const, reason: "unsupported_header_mode" },
  { result: new Error("never print a local path or file bytes"), reason: "unavailable" },
])("distinguishes a $reason failure without exposing the source", async ({ result, reason }) => {
  const harness = ioWith(result);
  expect(await invoke("redaction-control.sqlite", harness.io)).toBe(1);
  expect(harness.answered()).toMatchObject({ status: "failed", reason });
  expect(JSON.stringify(harness.answered())).not.toMatch(/redaction-control|never print/);
});

it.each(["postgresql://sample:secret@server.invalid/source.db", "file:///private/file.sqlite", "\\\\server\\share\\store.db",
  "//server/share/store.sqlite", "C:relative.db", "local.db:stream.sqlite", ".env"])("does not probe non-file or unsupported input %s", async (name) => {
  const harness = ioWith(observed());
  expect(await invoke(name, harness.io)).toBe(1);
  expect(harness.answered()).toMatchObject({ reason: "not_local_filename" });
  expect(JSON.stringify(harness.answered())).not.toContain(name);
  expect(harness.probeSqliteFile).not.toHaveBeenCalled();
});

it("refuses ambiguous targets and a host with no bounded file port", async () => {
  const unsupported = ioWith();
  expect(await invoke("snapshot.sqlite", unsupported.io)).toBe(1);
  expect(unsupported.answered()).toMatchObject({ status: "failed", reason: "host_unavailable" });
  const harness = ioWith(observed());
  expect(await runMutiny(["doctor", "model.json", "--sqlite-file", "snapshot.sqlite", "--json"], harness.io)).toBe(2);
  expect(await runMutiny(["doctor", "--sqlite-file", "first.sqlite", "--sqlite-file", "second.sqlite", "--json"], harness.io)).toBe(2);
  expect(harness.probeSqliteFile).not.toHaveBeenCalled();
});

it("the real executable checks a native local library store and a WAL-format copy without changing bytes or sidecars", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mutiny-doctor-sqlite-"));
  const file = path.join(dir, "snapshot.sqlite");
  const wal = path.join(dir, "checkpointed.sqlite");
  const directory = path.join(dir, "not-a-file.sqlite");
  try {
    await mkdir(directory);
    const build = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { LocalFirmParts } from "./packages/bim-devserver/src/firm-parts.ts";
      import { DatabaseSync } from "node:sqlite";
      const serverStore = new LocalFirmParts(process.argv[1]);
      serverStore.close();
      const checkpointed = new DatabaseSync(process.argv[2]);
      checkpointed.exec("PRAGMA journal_mode = WAL; CREATE TABLE synthetic (v TEXT); INSERT INTO synthetic VALUES ('not in report')");
      checkpointed.close();
    `, file, wal], { encoding: "utf8", cwd: root, timeout: 60000 });
    expect(build.status).toBe(0);
    const names = await readdir(dir);
    expect(names.sort()).toEqual(["checkpointed.sqlite", "not-a-file.sqlite", "snapshot.sqlite"]);
    for (const [source, format] of [[file, "rollback"], [wal, "wal"]]) {
      const bytes = await readFile(source!);
      const before = await stat(source!);
      const run = spawnSync(process.execPath, [bin, "doctor", "--sqlite-file", source!, "--json"], { encoding: "utf8", cwd: dir, timeout: 60000 });
      expect(run.status).toBe(0);
      expect(JSON.parse(run.stdout).checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: "sqlite-file", status: "ok", evidence: expect.objectContaining({ journalFormat: format, mountMode: "unknown" }) }),
      ]));
      expect(run.stdout + run.stderr).not.toMatch(/snapshot\.sqlite|checkpointed\.sqlite|not in report/);
      expect(await readFile(source!)).toEqual(bytes);
      const after = await stat(source!);
      expect([after.mtimeMs, after.ctimeMs]).toEqual([before.mtimeMs, before.ctimeMs]);
    }
    const nonFile = spawnSync(process.execPath, [bin, "doctor", "--sqlite-file", directory, "--json"], { encoding: "utf8", cwd: dir, timeout: 60000 });
    expect(nonFile.status).toBe(1);
    expect(JSON.parse(nonFile.stdout).checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "sqlite-file", status: "failed", reason: "not_regular" }),
    ]));
    expect((await readdir(dir)).sort()).toEqual(names.sort());
  } finally {
    for (const safeFile of [file, wal, wal + "-wal", wal + "-shm"]) await rm(safeFile, { force: true });
    await rmdir(directory);
    await rmdir(dir);
  }
}, 120000);
