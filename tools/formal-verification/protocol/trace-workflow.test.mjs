import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { diagnoseReplay, minimizeTrace, pinRegression, readJson, writeJson } from "./trace-reduction.mjs";
import { compareSnapshots } from "./trace-workflow.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const regression = fileURLToPath(new URL("./regressions/recovered-save/committed-before-reply.json", import.meta.url));

function scratch() {
  // Keep the generated test adjacent to its imports on Windows, even when
  // the checkout and TEMP are on different drives.
  return mkdtempSync(fileURLToPath(new URL("./.trace-test-", import.meta.url)));
}

test("reduction preserves the failing recovery reply, not a malformed or unrelated failure", () => {
  const dir = scratch();
  try {
    const witness = readJson(regression);
    witness.splice(3, 0, ["submit", "b", "k0", "p0", "-", 0, 1], ["reply", "b", "k0", "p0", "saved", 1, 1]);
    witness.at(-1)[5] = 2; // The observed revision is 1. This is a deliberately false expectation.
    const input = join(dir, "bad-revision.json");
    writeJson(input, witness);
    const result = minimizeTrace(input, [5, 6]); // Preserve takeover and its retry, not a plain save.
    assert.deepEqual(result.removedIndexes, [3, 4]);
    assert.deepEqual(result.mismatch, { assertion: "committed-revision", originalIndex: 7, index: 5 });
    const other = join(dir, "wrong-client-reply.json");
    const malformed = structuredClone(result.schedule);
    malformed.at(-1)[1] = "b";
    writeJson(other, malformed);
    assert.equal(diagnoseReplay(other).kind, "not-replayed");
    assert.throws(() => minimizeTrace(other), /needs an observed behavior mismatch/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a generated TypeScript replay fails on a wrong expectation and a changed fixture cannot silently pass", () => {
  const dir = scratch();
  try {
    const schedule = readJson(regression);
    schedule.at(-1)[5] = 2;
    const input = join(dir, "wrong.json");
    writeJson(input, schedule);
    const pinned = pinRegression(input, join(dir, "regression"), "wrong-recovery-answer");
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT; // Start a real nested runner, not an already-isolated test worker.
    const launch = () => spawnSync(process.execPath, ["--import", "tsx", "--test", pinned.test], {
      cwd: root, env, encoding: "utf8", timeout: 40_000, windowsHide: true,
    });
    const broken = launch();
    assert.equal(broken.status, 1, broken.stderr);
    assert.match(broken.stdout, /different committed revision/u);
    schedule.at(-1)[5] = 1;
    writeFileSync(pinned.fixture, JSON.stringify(schedule));
    const replaced = launch();
    assert.equal(replaced.status, 1, replaced.stderr);
    assert.match(replaced.stdout, /replay fixture changed/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each input category invalidates old evidence, as does a checker version change", () => {
  const inputs = ["code", "spec", "fixture", "checker"].map(category => ({ category, path: category + ".file", sha256: "old" }));
  const baseline = { inputs, tools: { node: "old", tsx: "old" } };
  assert.deepEqual(compareSnapshots(baseline, structuredClone(baseline)), []);
  for (const [index, input] of inputs.entries()) {
    const current = structuredClone(baseline);
    current.inputs[index].sha256 = "new";
    assert.deepEqual(compareSnapshots(baseline, current), [{ category: input.category, path: input.path, reason: "changed" }]);
    current.inputs[index].sha256 = null;
    assert.deepEqual(compareSnapshots(baseline, current), [{ category: input.category, path: input.path, reason: "missing" }]);
  }
  const newChecker = { ...baseline, tools: { ...baseline.tools, tsx: "new" } };
  assert.deepEqual(compareSnapshots(baseline, newChecker), [{ category: "checker", path: "tsx", reason: "version-changed" }]);
});
