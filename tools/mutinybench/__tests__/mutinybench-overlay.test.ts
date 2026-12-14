/**
 * @jest-environment node
 *
 * IDEA-409: repaired cases ship as an overlay (a set given to `check
 * --requests` whose lines replace the bank's by id), and every score names
 * both the bank's hash and the overlay's, so a score made with the overlay
 * stays apart from one made with the bank alone.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { scoreRunFolder, scoreSources, scoreSourcesLine, sha256Of } from "../check-run";

const BANK = { external: false, file: "tools/mutinybench/requests/requests.v3.jsonl", sha256: "b".repeat(64), count: 80 };
const REQUEST = { id: "QA-01", task: "question", model: "empty", setup_script: null, check_positive: [{ on: "reply", any: ["done"] }] };
const REPAIRED = { ...REQUEST, check_positive: [{ on: "reply", any: ["ok"] }] };

function runFolder(): string {
  const runDir = mkdtempSync(path.join(os.tmpdir(), "mutinybench-overlay-"));
  const dir = path.join(runDir, "QA-01", "1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "trace.jsonl"), `${JSON.stringify({ type: "run_start", run_id: "r", request_id: "QA-01", rep: 1, request: REQUEST })}\n`);
  writeFileSync(path.join(dir, "summary.json"), JSON.stringify({ run_id: "r", request_id: "QA-01", rep: 1, attribution: "agent",
    request: { model: "empty", setup_script: null }, model: { diff: null }, reply: { text: "ok" } }));
  return runDir;
}

const parse = (text: string) => text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>);
const manifest = { agent_name: "someone", agent_builtin: false, request_set: BANK };

describe("bench overlay hash in every score", () => {
  test("with no overlay, the score names the bank's hash and says there is no overlay", () => {
    const runDir = runFolder();
    try {
      const out = scoreRunFolder(runDir, manifest, null, parse);
      expect(out.lines[0]).toBe(`Checked against bank tools/mutinybench/requests/requests.v3.jsonl (sha256 ${"b".repeat(12)}, 80 requests) and no overlay.`);
      const passK = JSON.parse(readFileSync(path.join(runDir, "pass_k.json"), "utf8"));
      expect(passK.sources).toEqual({ bank: { name: BANK.file, sha256: BANK.sha256, count: 80 }, overlay: null });
      const checks = JSON.parse(readFileSync(path.join(runDir, "QA-01", "1", "checks.json"), "utf8"));
      expect(checks).toMatchObject({ checks_from: "trace", verdict: "fail" });
      expect(checks).not.toHaveProperty("checks_from_sha256");
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });

  test("with an overlay, the score records its hash beside the bank's, and the runs it replaced", () => {
    const runDir = runFolder();
    try {
      const text = `${JSON.stringify(REPAIRED)}\n${JSON.stringify({ ...REQUEST, id: "QA-99" })}\n`;
      const sha = sha256Of(text);
      const out = scoreRunFolder(runDir, manifest, { text: Buffer.from(text), name: "requests/overlay-2026-12-08.jsonl" }, parse);
      expect(out.lines[0]).toBe(`Checked against bank ${BANK.file} (sha256 ${"b".repeat(12)}, 80 requests) and overlay requests/overlay-2026-12-08.jsonl (sha256 ${sha.slice(0, 12)}, 2 requests, 1 of them in these runs).`);
      const passK = JSON.parse(readFileSync(path.join(runDir, "pass_k.json"), "utf8"));
      expect(passK.sources).toEqual({
        bank: { name: BANK.file, sha256: BANK.sha256, count: 80 },
        overlay: { name: "requests/overlay-2026-12-08.jsonl", sha256: sha, count: 2, replaced: 1 },
      });
      const checks = JSON.parse(readFileSync(path.join(runDir, "QA-01", "1", "checks.json"), "utf8"));
      expect(checks).toMatchObject({ checks_from: "requests/overlay-2026-12-08.jsonl", checks_from_sha256: sha, verdict: "pass" });
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });

  test("a manifest that didn't record the bank's hash says so, never a made-up one", () => {
    const s = scoreSources(undefined, null, []);
    expect(s.bank).toEqual({ name: "request set not recorded in the manifest", sha256: null, count: null });
    expect(scoreSourcesLine(s)).toBe("Checked against bank request set not recorded in the manifest (sha256 hash not recorded) and no overlay.");
    expect(scoreSources({ label: "holdout 2027-01", sha256: "c".repeat(64), count: 5 }, null, []).bank.name).toBe("holdout 2027-01");
  });
});
