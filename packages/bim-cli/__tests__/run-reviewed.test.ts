/** @jest-environment node */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { starterModel } from "@permitzip/bim-mcp/local";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";

jest.setTimeout(90_000);
const sha = (bytes: string | Uint8Array) => createHash("sha512").update(bytes).digest("hex");
const saved = modelFileText(starterModel("reviewed-script-test"));
const WALL = `import { defineScript, units, building, documents } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {},
  run(ctx) {
    ctx.label("Make an approved synthetic wall");
    building.walls(ctx, { level: "Level 1", points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(20), y: units.ft(0) }], thickness: units.in(6), height: units.ft(10) });
  },
});`;
const EMPTY_VIEW = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {},
  run(ctx) {
    ctx.label("Make an empty plan");
    ctx.edit({ type: "create_view", viewId: "empty", name: "Synthetic empty", viewType: "floor_plan", props: { level: "Level 1" },
      crop: { min: { x: 0, y: 0 }, max: { x: 7000, y: 6000 } } });
  },
});`;
const profile = JSON.stringify({ schema: "mutiny.check-profile/v1", id: "fixture-firm", revision: 1, layer: "firm",
  stages: { issue: [{ rule: "view-shows-nothing", version: 1, severityFloor: "error" }] } });

async function run(opts: { source: string; profile?: string; hash?: string; model?: string; stage?: string; exists?: boolean; mutateDuringReview?: boolean }) {
  const files: Record<string, string> = { "input.json": opts.model ?? saved, "run.ts": opts.source, "firm.json": opts.profile ?? profile };
  const writes: [string, Uint8Array][] = [];
  let outputs = "";
  let error = "";
  let reads = 0;
  const io: MutinyIo = {
    repoRoot: process.cwd(), readFile: async (name) => {
      if (opts.mutateDuringReview && name === "input.json" && ++reads > 1) return Buffer.from(files[name]! + " ");
      return Buffer.from(files[name]!);
    },
    readFileIfExists: async () => null,
    writeFile: async () => { throw new Error("The in-place writer must not run."); },
    writeNewFile: async (name, bytes) => { if (opts.exists) return false; writes.push([name, bytes]); return true; },
    stdout: (s) => { outputs = s; }, stderr: (s) => { error = s; },
  };
  const args = ["run-reviewed", "run.ts", "--model", "input.json", "--stage", opts.stage ?? "issue",
    "--firm-profile", "firm.json", "--firm-sha512", sha(files["firm.json"]!), "--json"];
  if (opts.hash) args.push("--approved-plan-sha512", opts.hash, "--out", "fresh.json");
  const code = await runMutiny(args, io);
  return { code, error, report: outputs ? JSON.parse(outputs) : null, writes };
}

test("pins the base bytes, exact script, configuration and native output before saving a new file", async () => {
  const preview = await run({ source: WALL });
  expect(preview).toMatchObject({ code: 0, error: "", writes: [], report: { status: "awaiting_approval", nothing_changed: true,
    plan: { baseRevision: 0, candidateRevision: 1, blockers: 0, scriptSha512: sha(WALL), baseModelSha512: sha(saved) } } });
  const result = await run({ source: WALL, hash: preview.report.planSha512 });
  expect(result).toMatchObject({ code: 0, error: "", report: { status: "saved_new_model", planSha512: preview.report.planSha512 } });
  expect(result.writes).toHaveLength(1);
  const bytes = result.writes[0]![1];
  expect(result.report.outputModelSha512).toBe(sha(bytes));
  expect(Object.values(JSON.parse(new TextDecoder().decode(bytes)).elements)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "wall" })]));
});

test("raises a blocking candidate lint finding without persisting the temporary candidate", async () => {
  const result = await run({ source: EMPTY_VIEW });
  expect(result).toMatchObject({ code: 1, error: "", writes: [], report: { status: "review_blocked", nothing_changed: true,
    plan: { blockers: 1, baseRevision: 0, candidateRevision: 1 },
    findingDetails: [expect.objectContaining({ rule: "view-shows-nothing", severity: "error" })] } });
  expect(result.report).not.toHaveProperty("planSha512");
});

test("rejects replaced script, model, stage or profile after preview even if re-pinned", async () => {
  const preview = await run({ source: WALL });
  const hash = preview.report.planSha512 as string;
  for (const opts of [{ source: WALL + "\n" }, { source: WALL, model: saved + "\n" }, { source: WALL, stage: "review" },
    { source: WALL, profile: profile.replace('"revision":1', '"revision":2') }]) {
    expect(await run({ ...opts, hash })).toMatchObject({ code: 1, writes: [], error: expect.stringContaining("approval does not match") });
  }
});

test("does not publish an editing script's requested artifact during a model-only review", async () => {
  const name = "withheld-" + randomUUID() + ".glb";
  const path = join(tmpdir(), "mutinybim-exports", name);
  const source = WALL.replace("  },", `    documents.exportModel(ctx, { format: "glb", scope: "model", fileName: "${name}" });\n  },`);
  expect(existsSync(path)).toBe(false);
  expect(await run({ source })).toMatchObject({ code: 1, writes: [], report: { status: "native_check_refused", nothing_changed: true,
    reason: expect.stringContaining("out of scope") } });
  expect(existsSync(path)).toBe(false);
});

test("reports a changed input during approval and will not replace an output file", async () => {
  const preview = await run({ source: WALL });
  const hash = preview.report.planSha512 as string;
  expect(await run({ source: WALL, hash, mutateDuringReview: true })).toMatchObject({ code: 1, writes: [], error: expect.stringContaining("changed during review") });
  expect(await run({ source: WALL, hash, exists: true })).toMatchObject({ code: 1, writes: [], error: expect.stringContaining("No file was replaced") });
});
