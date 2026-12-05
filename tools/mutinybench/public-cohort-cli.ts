// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fingerprintModel } from "./fingerprint";
import type { RunSummary } from "./run-one";
import { gradePublicCase, publicCohortCases, stagePublicCohort, type PublicCohort } from "./public-cohort";

const files = path.resolve(__dirname, "requests");
const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, "utf8")) as T;

function report(run: string, cohort: PublicCohort): void {
  const cases = publicCohortCases(readFileSync(path.join(files, "requests.v3.jsonl"), "utf8"), cohort);
  const results = cases.map((entry) => {
    const request = entry.request;
    const stem = request.setup_script ? `${request.model}+setup-${request.id}` : request.model;
    const basePath = path.join(run, "_models", `${stem}.model.json`);
    const base = existsSync(basePath) ? readJson<Parameters<typeof gradePublicCase>[1]>(basePath) : null;
    const attempts = Array.from({ length: cohort.repeats }, (_, i) => {
      const trial = path.join(run, request.id, String(i + 1));
      const summaryPath = path.join(trial, "summary.json");
      const modelPath = path.join(trial, "model-after.json");
      if (!existsSync(summaryPath) || !existsSync(modelPath)) return { rep: i + 1, verdict: "unchecked", reasons: ["Missing completed trial or final model."] };
      const summary = readJson<RunSummary>(summaryPath);
      if (summary.request_id !== request.id || summary.rep !== i + 1 || summary.request.model !== request.model ||
          summary.request.setup_script !== request.setup_script || summary.request.text !== request.request || summary.attribution !== "agent") {
        return { rep: i + 1, verdict: "unchecked", reasons: ["This trial does not identify the exact case or a finished agent attempt."] };
      }
      const final = readJson<Parameters<typeof gradePublicCase>[2]>(modelPath);
      if (!base || !final || fingerprintModel(base).model_fp !== summary.model.before_fp || fingerprintModel(final).model_fp !== summary.model.after_fp) {
        return { rep: i + 1, verdict: "unchecked", reasons: ["The saved model pair does not match the trial fingerprints."] };
      }
      return { rep: i + 1, wallMs: summary.wall_ms, ...gradePublicCase(entry, base, final) };
    });
    const complete = attempts.every((attempt) => attempt.verdict === "pass" || attempt.verdict === "fail");
    return { id: request.id, status: complete ? "complete" : "incomplete", passed: complete ? attempts.filter((a) => a.verdict === "pass").length : null, attempts };
  });
  process.stdout.write(`${JSON.stringify({ sourceSha256: cohort.sourceSha256, repeats: cohort.repeats, results }, null, 2)}\n`);
}

try {
  const [action, file] = process.argv.slice(2);
  if ((action !== "stage" && action !== "report") || !file || process.argv.length !== 4) {
    throw new Error("Use `public-cohort-cli.ts stage <new-directory>` or `public-cohort-cli.ts report <run-directory>`.");
  }
  const cohort = readJson<PublicCohort>(path.join(files, "public-cohort.json"));
  if (action === "stage") stagePublicCohort(files, path.resolve(file), cohort);
  else report(path.resolve(file), cohort);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
