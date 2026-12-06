/** @jest-environment node */
import { createHash } from "node:crypto";
import { executeCommand, type ModelState } from "@permitzip/bim-kernel";
import { starterModel } from "@permitzip/bim-mcp/local";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";

const sha = (s: string) => createHash("sha512").update(s).digest("hex");
const empty = () => starterModel("fixture-check-profiles");
function emptyPlans(count = 1): ModelState {
  let model = empty();
  for (let i = 0; i < count; i += 1) {
    const result = executeCommand(model, { type: "create_view", viewId: "empty-" + i, name: "Empty plan " + i,
      viewType: "floor_plan", props: { level: "Level 1" }, crop: { min: { x: 0, y: 0 }, max: { x: 7000, y: 6000 } } });
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  return model;
}
const rule = (name: string, severityFloor: string, extra: Record<string, unknown> = {}) => ({ rule: name, version: 1, severityFloor, ...extra });
const wire = (layer: "firm" | "project", stages: object) => JSON.stringify({
  schema: "mutiny.check-profile/v1", id: layer + "-synthetic", revision: 1, layer, stages,
});

async function run(model: ModelState, stage: string, opts: {
  firm?: string; project?: string; firmHash?: string; projectHash?: string; max?: number; legacy?: boolean;
} = {}) {
  const files: Record<string, string> = { "saved.json": modelFileText(model), "firm.json": opts.firm ?? "", "project.json": opts.project ?? "" };
  const writeFile = jest.fn();
  const writeNewFile = jest.fn();
  let output = "";
  let error = "";
  const io: MutinyIo = {
    repoRoot: process.cwd(), readFile: async (name) => Buffer.from(files[name]!),
    readFileIfExists: async (name) => files[name] !== undefined ? Buffer.from(files[name]) : null,
    writeFile, writeNewFile, stdout: (s) => { output = s; }, stderr: (s) => { error = s; },
  };
  const args = opts.legacy ? [] : ["--stage", stage];
  if (opts.firm) args.push("--firm-profile", "firm.json", "--firm-sha512", opts.firmHash ?? sha(opts.firm));
  if (opts.project) args.push("--project-profile", "project.json", "--project-sha512", opts.projectHash ?? sha(opts.project));
  if (opts.max) args.push("--max", String(opts.max));
  const code = await runMutiny(["check", "saved.json", ...args, "--json"], io);
  expect(writeFile).not.toHaveBeenCalled();
  expect(writeNewFile).not.toHaveBeenCalled();
  return { code, error, report: output ? JSON.parse(output) : null };
}

test("same saved model progresses from lightweight to review to blocking issue without lowering the firm floor", async () => {
  const model = emptyPlans(3);
  const firm = wire("firm", { review: [rule("view-shows-nothing", "warning")], issue: [rule("view-shows-nothing", "error")] });
  const project = wire("project", { issue: [rule("view-shows-nothing", "info")] });
  const a = await run(model, "author", { firm, project });
  const r = await run(model, "review", { firm, project });
  const i = await run(model, "issue", { firm, project, max: 1 });
  expect(a).toMatchObject({ code: 0, report: { status: "pass", ruleset: "coordination", findingCounts: { warning: 0 } } });
  expect(r).toMatchObject({ code: 0, report: { status: "pass", ruleset: "default", findingCounts: { warning: 3 } } });
  expect(i).toMatchObject({ code: 1, report: { status: "fail", ruleset: "issue", blockers: 3, totalFindings: 3,
    findingCounts: { error: 3 }, findings: [expect.objectContaining({ rule: "view-shows-nothing", severity: "error" })],
    configuredRules: expect.arrayContaining([expect.objectContaining({ rule: "view-shows-nothing", version: 1, configuredSeverity: "error" })]),
    receipt: { modelSha512: sha(modelFileText(model)), revision: model.revision,
      profiles: [{ id: "firm-synthetic", layer: "firm", revision: 1, sha512: sha(firm) }, { id: "project-synthetic", layer: "project", revision: 1, sha512: sha(project) }] } } });
  expect(i.report.receipt.configurationSha512).not.toBe(r.report.receipt.configurationSha512);
});

test("a required linked check is held instead of passed on a model with no linked evidence", async () => {
  const project = wire("project", { review: [rule("level-name-mismatch", "warning", { requireAvailable: true })] });
  const result = await run(empty(), "issue", { project });
  expect(result).toMatchObject({ code: 1, report: { status: "fail",
    requiredNotChecked: [{ rule: "level-name-mismatch", reason: "No linked model with levels" }],
    receipt: { scope: "saved_native_model_no_links_or_edits" } } });
});

test("rejects replaced bytes, unregistered versions and unknown policy fields", async () => {
  const model = empty();
  const firm = wire("firm", { review: [rule("view-shows-nothing", "warning")] });
  expect(await run(model, "review", { firm, firmHash: "0".repeat(128) })).toMatchObject({ code: 1, error: expect.stringContaining("do not match") });
  expect(await run(model, "author", { firm: wire("firm", { issue: [rule("view-shows-nothing", "error", { version: 2 })] }) }))
    .toMatchObject({ code: 1, error: expect.stringContaining("version 2 is not available") });
  expect(await run(model, "review", { firm: wire("firm", { review: [rule("view-shows-nothing", "error", { enabled: false })] }) }))
    .toMatchObject({ code: 1, error: expect.stringContaining("Invalid check profile") });
  expect(await run(model, "review", { firm: wire("project", {}) })).toMatchObject({ code: 1, error: expect.stringContaining("not a firm profile") });
  expect(await run(model, "review", { firm: wire("firm", { review: [rule("edited-operator-view", "error")] }) }))
    .toMatchObject({ code: 1, error: expect.stringContaining("before-and-after") });
});

test("a named document check can be brought forward without changing the legacy CLI baseline", async () => {
  const model = emptyPlans();
  const project = wire("project", { author: [rule("view-shows-nothing", "error")] });
  expect(await run(model, "", { legacy: true })).toMatchObject({ code: 0, report: { status: "pass", ruleset: "coordination" } });
  expect(await run(model, "author", { project })).toMatchObject({ code: 1, report: { status: "fail",
    findings: [expect.objectContaining({ rule: "view-shows-nothing", severity: "error" })] } });
});
