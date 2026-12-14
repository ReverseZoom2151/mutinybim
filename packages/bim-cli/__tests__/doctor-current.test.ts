/** @jest-environment node */
import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { runMutiny, type MutinyIo } from "../src/cli";

const root = path.resolve(__dirname, "../../..");
const bin = path.resolve(__dirname, "../bin/mutiny.mjs");

function harness(overrides: Partial<MutinyIo> = {}) {
  const stdout = jest.fn();
  const readFileIfExists = jest.fn<Promise<Uint8Array | null>, [string]>();
  const writeFile = jest.fn();
  const writeNewFile = jest.fn();
  const io: MutinyIo = {
    repoRoot: root, readFile: jest.fn(), readFileIfExists, writeFile, writeNewFile,
    stdout, stderr: jest.fn(), env: {}, ...overrides,
  };
  return { io, readFileIfExists, writeFile, writeNewFile, answer: () => JSON.parse(stdout.mock.calls[0]?.[0] ?? "{}") };
}

it("reports an explicitly required adapter as missing without constructing any tool host", async () => {
  const missing = harness();
  expect(await runMutiny(["doctor", "--require-tool-packs", "--json"], missing.io)).toBe(1);
  expect(missing.answer().checks).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "tool-packs", status: "failed" }),
    expect.objectContaining({ id: "model", status: "skipped" }),
  ]));
  const createPacks = jest.fn();
  const ready = harness({ packsFor: createPacks });
  expect(await runMutiny(["doctor", "--require-tool-packs", "--json"], ready.io)).toBe(0);
  expect(createPacks).not.toHaveBeenCalled();
  expect(ready.readFileIfExists).not.toHaveBeenCalled();
  expect(ready.writeFile).not.toHaveBeenCalled();
});

it("distinguishes missing, denied, corrupt, and server backup inputs without echoing paths or data", async () => {
  const h = harness();
  const cases: { readonly value?: Uint8Array | null; readonly error?: Error; readonly message: RegExp }[] = [
    { value: null, message: /check the path/i },
    { error: new Error("private-path-or-value"), message: /mount permissions/i },
    { value: new Uint8Array([0xC0]), message: /not a readable single-model snapshot/i },
    { value: new TextEncoder().encode(JSON.stringify({ main: { head: {} } })), message: /saved model server/i },
  ];
  for (const item of cases) {
    if (item.error) h.readFileIfExists.mockRejectedValueOnce(item.error);
    else h.readFileIfExists.mockResolvedValueOnce(item.value ?? null);
    expect(await runMutiny(["doctor", "non-reportable-path", "--json"], h.io)).toBe(1);
    const result = JSON.parse((h.io.stdout as jest.Mock).mock.lastCall?.[0] ?? "{}");
    const model = result.checks.find((row: { id: string }) => row.id === "model");
    expect(model).toMatchObject({ status: "failed", message: expect.stringMatching(item.message) });
    expect(JSON.stringify(result)).not.toMatch(/non-reportable-path|private-path-or-value/);
  }
  expect(h.writeFile).not.toHaveBeenCalled();
  expect(h.writeNewFile).not.toHaveBeenCalled();
});

it("opens a real snapshot through the bin without changes and diagnoses an isolated missing loader", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mutiny-doctor-"));
  try {
    const model = path.join(dir, "snapshot.model.json");
    const original = JSON.stringify({ modelId: "synthetic", revision: 3, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
    await writeFile(model, original);
    const run = spawnSync(process.execPath, [bin, "doctor", model, "--require-tool-packs", "--expect-revision", "3", "--json"], { env: { ...process.env, MUTINYBIM_OPT_IN_ADDONS: "" }, encoding: "utf8", cwd: dir, timeout: 60000 });
    expect({ status: run.status, error: run.error, stderr: run.stderr }).toEqual({ status: 0, error: undefined, stderr: "" });
    expect(JSON.parse(run.stdout).checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "model", status: "ok", message: expect.stringContaining("revision 3") }),
    ]));
    expect(await readdir(dir)).toEqual(["snapshot.model.json"]);
    expect(await readFile(model, "utf8")).toBe(original);
    const standalone = path.join(dir, "mutiny.mjs");
    await copyFile(bin, standalone);
    const isolated = spawnSync(process.execPath, [standalone, "doctor", model, "--json"], { encoding: "utf8", cwd: dir, timeout: 60000 });
    expect(isolated.status).toBe(1);
    expect(JSON.parse(isolated.stdout).checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "cli", status: "failed", message: expect.stringContaining("loader") }),
      expect.objectContaining({ id: "model", status: "skipped" }),
    ]));
  } finally {
    // Both names are created by this test in its newly allocated temporary directory.
    await rm(path.join(dir, "snapshot.model.json"), { force: true });
    await rm(path.join(dir, "mutiny.mjs"), { force: true });
    await (await import("node:fs/promises")).rmdir(dir);
  }
}, 120000);

it("compares the supplied revision on single snapshots and saved Main without attempting a write", async () => {
  const snapshot = { modelId: "synthetic", revision: 3, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const host = { main: { head: snapshot, history: [] }, registry: {}, copies: {} };
  for (const raw of [snapshot, host, { format: "mutinybim-web/model@2", host }]) {
    for (const [expected, cause] of [["4", "stale"], ["2", "newer"], ["3", undefined]] as const) {
      const h = harness({ env: {} });
      h.readFileIfExists.mockResolvedValueOnce(new TextEncoder().encode(JSON.stringify(raw)));
      expect(await runMutiny(["doctor", "non-reportable-path", "--expect-revision", expected, "--json"], h.io)).toBe(cause ? 1 : 0);
      expect(h.answer().checks).toContainEqual(expect.objectContaining({ id: "model", status: cause ? "failed" : "ok", ...(cause ? { cause } : {}) }));
      expect(JSON.stringify(h.answer())).not.toContain("non-reportable-path");
      expect(h.writeFile).not.toHaveBeenCalled();
      expect(h.writeNewFile).not.toHaveBeenCalled();
    }
  }
});

it("rejects ambiguous revisions before file or database access", async () => {
  const h = harness({ env: {}, probeSqliteFile: jest.fn() });
  for (const args of [
    ["--expect-revision", "0"], ["--sqlite-file", "db", "--expect-revision", "1"],
    ["m", "--expect-revision", "1", "--expect-revision", "2"],
    ...["-1", "3.5", "1e2", "9007199254740992", ""].map(n => ["m", "--expect-revision", n]),
  ]) expect(await runMutiny(["doctor", ...args], h.io)).toBe(2);
  expect(h.readFileIfExists).not.toHaveBeenCalled();
  expect(h.io.probeSqliteFile).not.toHaveBeenCalled();
});

it("cold-starts the bin with a denied manifest, missing package and stale snapshot as distinct results", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "mutiny-doctor-probe-"));
  const file = path.join(dir, "snapshot.model.json");
  try {
    const original = JSON.stringify({ modelId: "synthetic", revision: 3, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
    await writeFile(file, original);
    // Installed core library without an opt-in pack export. The second name intentionally does not resolve.
    const env = { ...process.env, MUTINYBIM_OPT_IN_ADDONS: "@permitzip/bim-kernel,bim-pack-missing-synthetic-123" };
    const run = spawnSync(process.execPath, [bin, "doctor", file, "--expect-revision", "4", "--probe-opt-in-addons", "--json"],
      { env, encoding: "utf8", cwd: dir, timeout: 90000 });
    expect(run.status).toBe(1);
    expect(JSON.parse(run.stdout).checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "opt-in-addons", package: "@permitzip/bim-kernel", cause: "denied" }),
      expect.objectContaining({ id: "opt-in-addons", package: "bim-pack-missing-synthetic-123", cause: "missing" }),
      expect.objectContaining({ id: "model", cause: "stale" }),
    ]));
    expect(run.stdout + run.stderr).not.toContain(file);
    expect(await readFile(file, "utf8")).toBe(original);
    expect(await readdir(dir)).toEqual(["snapshot.model.json"]);
  } finally {
    await rm(file, { force: true });
    await (await import("node:fs/promises")).rmdir(dir);
  }
}, 120000);
