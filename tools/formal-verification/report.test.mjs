import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { items, readPacket, summarize } from "./report.mjs";

const reportFile = fileURLToPath(new URL("./report.mjs", import.meta.url));
const sha256 = (content) => createHash("sha256").update(content).digest("hex");

async function fixture(t, changes = {}) {
  const root = await mkdtemp(join(tmpdir(), "mutiny-verification-test-"));
  const file = join(root, "evidence.json");
  const artifact = join(root, "run.txt");
  const output = "Synthetic evidence for report tests. Not a real verification result.\n";
  await writeFile(artifact, output);
  const entry = {
    item: 4, id: "opening-host-control", method: "model-checked", outcome: "pass",
    scope: "Two snapshots, synthetic", assumptions: ["No production code is executed."],
    tool: { name: "Test fixture", version: "1" },
    artifacts: [{ path: "run.txt", sha256: sha256(output) }],
    ...changes,
  };
  await writeFile(file, JSON.stringify({
    format: "mutinybim-verification/v1", sourceRevision: "a".repeat(40), checks: [entry],
  }));
  t.after(async () => {
    await Promise.all([unlink(file), unlink(artifact)]);
    await rmdir(root);
  });
  return { file, artifact };
}

test("includes evidence hashes and reports all eleven items without inventing evidence", async (t) => {
  const { file } = await fixture(t);
  const checks = await readPacket(file);
  assert.match(checks[0].packetSha256, /^[0-9a-f]{64}$/u);
  const report = summarize(checks);
  assert.equal(report.length, 11);
  assert.equal(report[3].status, "model-checked");
  assert.equal(report.filter(({ status }) => status === "not-checked").length, 10);
  assert.equal(report[3].evidence[0].sourceRevision, "a".repeat(40));
});

test("rejects a changed or missing evidence artifact", async (t) => {
  const { file, artifact } = await fixture(t);
  await writeFile(artifact, "different output");
  await assert.rejects(readPacket(file), /digest did not match/u);
});

test("rejects escaping paths even if the declared digest looks valid", async (t) => {
  const { file } = await fixture(t, { artifacts: [{ path: "../other", sha256: "a".repeat(64) }] });
  await assert.rejects(readPacket(file), /Invalid artifact/u);
});

test("requires explicit method, scope, tool version and assumptions", async (t) => {
  for (const changes of [{ method: "verified" }, { scope: "" }, { tool: { name: "No version" } }, { assumptions: [] }]) {
    const { file } = await fixture(t, changes);
    await assert.rejects(readPacket(file), /Invalid evidence|requires a scope|must name/u);
  }
});

test("a failing assertion stays failed even alongside a pass", async (t) => {
  const a = await fixture(t);
  const b = await fixture(t, { id: "a-second-check", outcome: "fail" });
  const result = await Promise.all([readPacket(a.file), readPacket(b.file)]);
  assert.equal(summarize(result.flat())[3].status, "failed");
  assert.throws(() => summarize(result[0].concat(result[0])), /Duplicate check/u);
});

test("a passing mutation is not a proof or a passing assertion", async (t) => {
  const { file } = await fixture(t, { role: "mutation" });
  assert.equal(summarize(await readPacket(file))[3].status, "not-checked");
});

test("test evidence does not substitute for a proof", async (t) => {
  const { file } = await fixture(t, { item: 6, method: "implementation-tested" });
  assert.equal(summarize(await readPacket(file))[5].status, "not-checked");
});

test("CLI has distinct exits for no evidence, check failure and invalid packet", async (t) => {
  const empty = JSON.parse(execFileSync(process.execPath, [reportFile, "--json"], { encoding: "utf8" }));
  assert.deepEqual(empty.items.map((row) => row.number), items.map((item) => item.number));
  assert.equal(spawnSync(process.execPath, [reportFile, "--require-all"]).status, 2);
  const failing = await fixture(t, { outcome: "fail" });
  assert.equal(spawnSync(process.execPath, [reportFile, failing.file]).status, 1);
  await writeFile(failing.file, "not JSON");
  assert.equal(spawnSync(process.execPath, [reportFile, failing.file]).status, 3);
});
