/**
 * @jest-environment node
 *
 * The local runner removes the temporary folder it builds its two files
 * into. Before, every LocalScriptRunner (each tool server start, each
 * `npm run example`, each test file) left a `mutinybim-script-runner-XXXXXX`
 * folder of about 10 MB in the temporary folder, never removed: thousands of
 * them piled up. Now: one folder per runner however many runs end in success,
 * a script error, a refused step or the time cap; it goes on `dispose()` and
 * when the process exits, normally or by an uncaught error; and a folder more
 * than a day old, left by a process that was killed, is removed by the next
 * process that builds a runner.
 *
 * Each case runs a host in a process of its own whose temporary folder (TMP,
 * TEMP, TMPDIR) is a folder of the test's, so it sees only what that host's
 * runner made.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { sliceModel, type ScriptRunRequest } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";

const REPO_ROOT = resolve(__dirname, "../../..");
const LIMITS = { memoryMb: 512, wallMs: 3_000, outputBytes: 2 * 1024 * 1024 };
const EMPTY: ModelState = { modelId: "runner-cleanup", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const script = (run: string): ScriptRunRequest => ({
  source: `import { defineScript } from "@permitzip/bim-script";\nexport default defineScript({ kind: "layout", reads: {}, parameters: {}, ${run} });\n`,
  scriptHash: "sha256:runner-cleanup",
  values: {},
  slice: sliceModel(EMPTY, {}),
});
const OK = script('run(ctx) { ctx.edit({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }); }');
const THROWS = script('run() { throw new Error("the wall has no level"); }');
const REFUSED = script('run(ctx) { ctx.edit({ type: "create_level", levelId: "L1", name: "One", elevationMm: 0 }); ctx.edit({ type: "create_level", levelId: "L1", name: "Again", elevationMm: 3000 }); }');
const FOREVER = script("run() { for (;;) {} }");

const PREFIX = "mutinybim-script-runner-";
const runnerFolders = (dir: string) => readdirSync(dir).filter((name) => name.startsWith(PREFIX));

describe("local-runner-cleanup", () => {
  const made: string[] = [];
  const freshTemp = (): string => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "mutinybim-runner-cleanup-")));
    made.push(dir);
    return dir;
  };
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  /**
   * Runs `body` in a host process of its own whose temporary folder is
   * `temp`. The body has `runner` (a LocalScriptRunner), `folders()` (the
   * runner folders in the temporary folder) and the requests by name.
   */
  function host(temp: string, body: string): { status: number | null; stdout: string; stderr: string } {
    const local = pathToFileURL(join(REPO_ROOT, "packages/bim-script-runner/src/local.ts")).href;
    const file = `${temp}-host.mts`;
    made.push(file);
    writeFileSync(
      file,
      [
        'import { readdirSync } from "node:fs";',
        'import { tmpdir } from "node:os";',
        `import { LocalScriptRunner } from ${JSON.stringify(local)};`,
        `const folders = () => readdirSync(tmpdir()).filter((name) => name.startsWith(${JSON.stringify(PREFIX)}));`,
        `const [OK, THROWS, REFUSED, FOREVER] = ${JSON.stringify([OK, THROWS, REFUSED, FOREVER])};`,
        `const runner = new LocalScriptRunner({ repoRoot: ${JSON.stringify(REPO_ROOT)}, limits: ${JSON.stringify(LIMITS)} });`,
        body,
        "",
      ].join("\n"),
    );
    const env: NodeJS.ProcessEnv = { ...process.env, TMP: temp, TEMP: temp, TMPDIR: temp };
    const child = spawnSync(process.execPath, ["--import", "tsx", file], { cwd: REPO_ROOT, env, encoding: "utf8", timeout: 170_000 });
    return { status: child.status, stdout: child.stdout, stderr: child.stderr };
  }
  const RUN_OK = 'console.log(JSON.stringify({ ok: (await runner.run(OK)).ok, folders: folders().length }));';

  it("keeps one folder however its runs end, and removes it on dispose", () => {
    const temp = freshTemp();
    const ended = host(
      temp,
      [
        "const outcomes = [];",
        "for (const request of [OK, THROWS, REFUSED, FOREVER]) { const result = await runner.run(request); outcomes.push(result.ok ? \"ok\" : result.code); }",
        "const during = folders().length;",
        "runner.dispose();",
        "console.log(JSON.stringify({ outcomes, during, disposed: folders().length }));",
      ].join("\n"),
    );
    expect(ended.status).toBe(0);
    expect(JSON.parse(ended.stdout.trim())).toEqual({ outcomes: ["ok", "script_error", "step_refused", "cap_time"], during: 1, disposed: 0 });
    expect(runnerFolders(temp)).toEqual([]);
  }, 180_000);

  it("removes its folder when the process ends normally", () => {
    const temp = freshTemp();
    const ended = host(temp, RUN_OK);
    expect(ended.status).toBe(0);
    expect(JSON.parse(ended.stdout.trim())).toEqual({ ok: true, folders: 1 });
    expect(runnerFolders(temp)).toEqual([]);
  }, 180_000);

  it("removes its folder when the process ends on an uncaught error", () => {
    const temp = freshTemp();
    const ended = host(temp, `${RUN_OK}\nthrow new Error("the host stopped");`);
    expect(ended.status).not.toBe(0);
    expect(JSON.parse(ended.stdout.trim())).toEqual({ ok: true, folders: 1 });
    expect(ended.stderr).toContain("the host stopped");
    expect(runnerFolders(temp)).toEqual([]);
  }, 180_000);

  it("removes a runner folder more than a day old that a killed process left, and keeps a newer one", () => {
    const temp = freshTemp();
    const old = join(temp, `${PREFIX}killed`);
    const recent = join(temp, `${PREFIX}running`);
    for (const folder of [old, recent]) {
      mkdirSync(join(folder, "lib"), { recursive: true });
      writeFileSync(join(folder, "lib", "script-child.cjs"), "");
    }
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    utimesSync(old, twoDaysAgo, twoDaysAgo);
    expect(host(temp, RUN_OK).status).toBe(0);
    expect(runnerFolders(temp)).toEqual([`${PREFIX}running`]);
  }, 180_000);

  it("never removes a folder it was given", async () => {
    const outDir = join(freshTemp(), "lib");
    const runner = new LocalScriptRunner({ repoRoot: REPO_ROOT, limits: LIMITS, outDir });
    expect(await runner.run(OK)).toMatchObject({ ok: true });
    runner.dispose();
    expect(readdirSync(outDir)).toEqual(expect.arrayContaining(["script-child.cjs", "script-runner.cjs"]));
  }, 180_000);
});
