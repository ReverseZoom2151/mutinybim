import type { ModelState } from "@permitzip/bim-kernel";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_PROMPT_TEMPLATE } from "./command";
import { classifyRun, parseRequestSet, planRuns, resumeProblems, runKeys, selectRequests, type BenchRequest, type RunIdentity, type RunKey, type RunOptions } from "./plan";
import { writeReader } from "./reader";
import { runFolder, runOne, type RunSummary } from "./run-one";
import { recoveryDrawing } from "./recovery-drawings";
import { digestFile, newRunEvidence, runPinChanges, sha256Bytes, sha256Value, validFixtureKey, writeEvidenceJson, type CasePins, type RunEvidence } from "./run-evidence";
import { SOURCE_RECOVERY_IDS, type PartialImportProof } from "./source-recovery";
import { buildModel, servedTools } from "./session";

/**
 * `run`: plans the runs, builds each model once, runs up to `--jobs` at a
 * time, and writes the run folder:
 *
 *   <out>/<run-id>/manifest.json            what was run, with which versions
 *   <out>/<run-id>/_models/<model>.json     each request's starting model
 *   <out>/<run-id>/<request-id>/<rep>/...   one folder per run (run-one.ts)
 *   <out>/<run-id>/index.json, reader.html  written at the end (reader.ts)
 */

export const REPO_ROOT = path.resolve(__dirname, "../..");
export const BENCH_DIR = __dirname;
export const DEFAULT_OUT = path.join(REPO_ROOT, ".mutinybench", "runs");
export const DEFAULT_REQUESTS = path.join(BENCH_DIR, "requests", "requests.v3.jsonl");
export const MANIFEST_SCHEMA = "mutinybench.manifest/1";
export const SOURCE_CONTROLS: readonly string[] = ["source-recovery", "source-recovery-shortcut"];
export const BUILTIN_AGENTS: readonly string[] = ["noop", "echo", "reference", "reference-stdio", ...SOURCE_CONTROLS];
export const DEFAULT_JOBS = 2;

function quoted(text: string): string {
  return `"${text}"`;
}

/** `node --import tsx <file>`, with absolute paths so it works from any folder. */
function nodeTsx(file: string): { readonly command: string; readonly args: string[] } {
  return { command: process.execPath, args: ["--import", pathToFileURL(require.resolve("tsx")).href, file] };
}

function commandLine(parts: { readonly command: string; readonly args: readonly string[] }): string {
  return [parts.command, ...parts.args].map(quoted).join(" ");
}

export function builtinCommand(name: string): string {
  const base = nodeTsx(path.join(BENCH_DIR, "agents", SOURCE_CONTROLS.includes(name) ? "source-recovery-control.ts" : "builtin.ts"));
  return commandLine({ command: base.command, args: [...base.args, name] });
}

export function stdioCommand(url: string): { readonly command: string; readonly args: readonly string[]; readonly line: string } {
  const base = nodeTsx(path.join(BENCH_DIR, "agents", "stdio-bridge.ts"));
  const parts = { command: base.command, args: [...base.args, url] };
  return { ...parts, line: commandLine(parts) };
}

function git(args: string[]): string {
  try {
    return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function packageVersion(dir: string): string {
  try {
    return String((JSON.parse(readFileSync(path.join(REPO_ROOT, dir, "package.json"), "utf8")) as { version?: unknown }).version ?? "");
  } catch {
    return "";
  }
}

export function versions(): Record<string, unknown> {
  return {
    repo_commit: git(["rev-parse", "HEAD"]),
    // Both product code and the on-demand harness are part of the execution pin.
    repo_dirty: git(["status", "--porcelain", "--", "packages", "services", "apps", "tools/mutinybench", "package.json", "package-lock.json", "tsconfig.json"]) !== "",
    packages: {
      "@permitzip/bim-kernel": packageVersion("packages/bim-kernel"),
      "@permitzip/bim-script": packageVersion("packages/bim-script"),
      "@permitzip/bim-script-runner": packageVersion("packages/bim-script-runner"),
      "@permitzip/bim-mcp": packageVersion("packages/bim-mcp"),
      "@permitzip/bim-first-party": packageVersion("packages/bim-first-party"),
      "@modelcontextprotocol/sdk": packageVersion("node_modules/@modelcontextprotocol/sdk"),
    },
    node: process.version,
    platform: `${process.platform} ${os.release()} ${process.arch}`,
  };
}

interface Manifest extends RunIdentity {
  readonly schema: typeof MANIFEST_SCHEMA;
  readonly run_id: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly agent_builtin: boolean;
  readonly request_set: { readonly file: string; readonly sha256: string; readonly count: number };
  readonly versions: Record<string, unknown>;
  readonly tools_served: readonly { readonly name: string; readonly description_sha256: string }[];
  readonly server_instructions: string;
  readonly repeat: number;
  readonly selected: readonly string[];
  /** Requests left out because this agent can't do them (the reference agent needs a reference script). */
  readonly not_applicable: readonly string[];
  readonly reproducibility?: RunEvidence;
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function readSummaries(runDir: string): RunSummary[] {
  const summaries: RunSummary[] = [];
  for (const entry of readdirSync(runDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
    const requestDir = path.join(runDir, entry.name);
    for (const rep of readdirSync(requestDir).sort((a, b) => Number(a) - Number(b))) {
      const file = path.join(requestDir, rep, "summary.json");
      if (existsSync(file)) summaries.push(JSON.parse(readFileSync(file, "utf8")) as RunSummary);
    }
  }
  return summaries;
}

function flagWords(s: RunSummary): string {
  const f = s.flags;
  return [
    s.attribution === "harness_fault"
      ? `HARNESS FAULT (${s.harness_fault?.stage}): ${s.harness_fault?.message.slice(0, 160)}`
      : s.attribution === "environment"
        ? s.environment?.source === "agent_service"
          ? `ENVIRONMENT: ${s.environment.message.slice(0, 160)}`
          : `ENVIRONMENT: the script runner didn't start (${s.environment?.tool} #${s.environment?.seq})`
        : s.attribution === "timeout"
          ? "timeout"
          : `exit ${s.agent_exit?.code}`,
    `${s.mcp.tool_calls} tool calls`,
    f.applied ? "applied" : "nothing applied",
    f.model_changed ? "model changed" : "model unchanged",
    f.replied ? "replied" : "no reply",
  ].join(", ");
}

export async function runCommand(options: RunOptions, log: (line: string) => void = (line) => process.stdout.write(`${line}\n`)): Promise<number> {
  const requestsFile = path.resolve(options.requests ?? DEFAULT_REQUESTS);
  const requestBytes = readFileSync(requestsFile);
  const all = parseRequestSet(new TextDecoder("utf-8", { fatal: true }).decode(requestBytes));
  const requestsDir = path.dirname(requestsFile);

  const builtin = options.agentCommand === null && BUILTIN_AGENTS.includes(options.agent);
  if (options.agentCommand === null && !builtin) {
    log(`"${options.agent}" isn't a built-in agent (${BUILTIN_AGENTS.join(", ")}). Give its command line with --agent-command.`);
    return 2;
  }
  if (builtin && options.agentModel) {
    log("Built-in controls do not use a model provider. Use --agent-model only with an external agent.");
    return 2;
  }
  const commandTemplate = options.agentCommand ?? builtinCommand(options.agent);
  const promptTemplate = options.promptTemplateFile ? readFileSync(path.resolve(options.promptTemplateFile), "utf8") : DEFAULT_PROMPT_TEMPLATE;
  const usesReference = builtin && options.agent.startsWith("reference");

  const selected = selectRequests(all, { only: options.only, task: options.task });
  const notApplicable = usesReference ? selected.filter((r) => !r.reference_script).map((r) => r.id)
    : builtin && SOURCE_CONTROLS.includes(options.agent) ? selected.filter((r) => !r.source_recovery || !SOURCE_RECOVERY_IDS.includes(r.id)).map((r) => r.id) : [];
  const requests = selected.filter((r) => !notApplicable.includes(r.id));
  if (requests.length === 0) {
    log("No request to run with this selection.");
    return 2;
  }

  const runId = options.runId ?? `${options.agent}-${stamp(new Date())}`;
  const outDir = path.resolve(options.out ?? DEFAULT_OUT);
  const runDir = path.join(outDir, runId);
  const modelsDir = path.join(runDir, "_models");
  const importReceiptFile = (id: string) => path.join(modelsDir, `import-${id}.json`);
  const importBytesFile = (id: string) => path.join(modelsDir, `import-${id}.ifc`);
  function readImportProof(id: string): PartialImportProof {
    if (!/^[\w.-]+$/.test(id)) throw new Error("The native fixture receipt id is invalid.");
    const file = importReceiptFile(id);
    if (digestFile(file) !== evidence.native_import_receipts?.[id]) throw new Error("The native fixture receipt no longer matches its saved digest.");
    const receipt = JSON.parse(readFileSync(file, "utf8")) as PartialImportProof;
    if (digestFile(importBytesFile(id)) !== receipt.source_sha256) throw new Error("The synthetic IFC no longer matches its reviewed byte digest.");
    return receipt;
  }
  mkdirSync(modelsDir, { recursive: true });

  const v = versions();
  const identity: RunIdentity = {
    agent_name: options.agent,
    agent_command: commandTemplate,
    request_set_sha256: sha256Bytes(requestBytes),
    repo_commit: String(v.repo_commit),
    time_limit_s: options.timeLimitS,
    approve: options.approve,
    prompt_template: promptTemplate,
  };
  const manifestPath = path.join(runDir, "manifest.json");
  let earlier: Manifest | null = null;
  if (existsSync(manifestPath)) {
    const saved = JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest;
    if (!saved.reproducibility) {
      log(`Run ${runId} predates exact run pins. Its existing reader and checks still work. Use a new --run-id to start pinned runs.`);
      return 2;
    }
    const problems = resumeProblems(saved, identity);
    if (problems.length > 0) {
      log(`Run ${runId} was started with other settings, so these runs can't join it: ${problems.join("; ")}. Use another --run-id, or the same settings to resume.`);
      return 2;
    }
    earlier = saved;
  }
  const served = await servedTools(REPO_ROOT, options.approve, path.join(runDir, "_models", "files"));
  const toolDefinitions = served.tools.map((tool) => tool.definition);
  const jobs = options.jobs ?? DEFAULT_JOBS;
  let evidence = newRunEvidence({
    repo_commit: identity.repo_commit,
    source_status: /^[a-f0-9]{40,64}$/.test(identity.repo_commit) && v.repo_dirty === false ? "clean" : "changed_or_unknown",
    lockfile_sha256: digestFile(path.join(REPO_ROOT, "package-lock.json")),
    runtime_sha256: sha256Value(v),
    tools_sha256: sha256Value(toolDefinitions),
    instructions_sha256: sha256Bytes(served.instructions),
    command_sha256: sha256Bytes(commandTemplate),
    prompt_template_sha256: sha256Bytes(promptTemplate),
    request_set_sha256: identity.request_set_sha256,
    agent_name: options.agent,
    agent_model: builtin ? "not_applicable" : options.agentModel ? { declared: options.agentModel } : "not_declared",
    approve: options.approve,
    jobs,
    time_limit_s: options.timeLimitS,
  });
  if (earlier?.reproducibility) {
    const saved = earlier.reproducibility;
    const problems = runPinChanges(saved, evidence);
    if (problems.length || evidence.pins.source_status !== "clean") {
      log(`Run ${runId} can't be resumed with a different or unverified runtime (${problems.join(", ") || "source has local changes"}). Use a new --run-id.`);
      return 2;
    }
    for (const [key, expected] of Object.entries(saved.fixtures)) {
      if (!validFixtureKey(key)) throw new Error("The run manifest has an invalid fixture key.");
      const fixture = path.join(modelsDir, `${key}.model.json`);
      if (!existsSync(fixture) || expected !== digestFile(fixture)) {
        log(`Run ${runId} has a missing or changed starting fixture (${key}). Restore the exact file or use a new --run-id.`);
        return 2;
      }
    }
    evidence = saved;
    for (const id of Object.keys(saved.native_import_receipts ?? {})) readImportProof(id);
  }
  const toolFile = path.join(modelsDir, "tool-definitions.json");
  if (earlier) {
    if (!existsSync(toolFile) || sha256Value(JSON.parse(readFileSync(toolFile, "utf8"))) !== evidence.pins.tools_sha256) {
      log(`Run ${runId} lost its exact tool definitions. Restore the original file or use a new --run-id.`);
      return 2;
    }
  }
  const cases = new Map(Object.entries(evidence.cases));
  const planned = new Map(Object.entries(evidence.planned));
  const sources = new Map<string, { readonly setup: Buffer | null; readonly reference: Buffer | null }>();
  const sourceBytes = (file: unknown) => typeof file === "string" ? readFileSync(path.resolve(requestsDir, file)) : null;
  for (const request of requests) {
    const setup = sourceBytes(request.setup_script);
    const reference = usesReference ? sourceBytes(request.reference_script) : null;
    const fixtureKey = request.setup_script ? `${request.model}+setup-${request.id}` : request.model;
    const pin: CasePins = { request_sha256: sha256Value(request), fixture_key: fixtureKey,
      setup_source_sha256: setup && sha256Bytes(setup), reference_source_sha256: reference && sha256Bytes(reference) };
    if (cases.has(request.id) && sha256Value(cases.get(request.id)) !== sha256Value(pin)) {
      log(`Run ${runId} has changed request or script bytes for ${request.id}. Use a new --run-id.`);
      return 2;
    }
    cases.set(request.id, pin);
    planned.set(request.id, Math.max(options.repeat, planned.get(request.id) ?? 0));
    sources.set(request.id, { setup, reference });
    const recovery = request.source_recovery;
    if (recovery?.type === "superseded_drawing") {
      for (const [release, sha] of [["R01", recovery.priorSha256], ["R02", recovery.currentSha256]] as const) {
        const bytes = recoveryDrawing(release);
        const artifact = path.join(modelsDir, `drawing-${request.id}-${release}.dxf`);
        if (sha256Bytes(bytes) !== sha) throw new Error("The authored drawing no longer matches the recovery case pin.");
        if (!existsSync(artifact)) writeFileSync(artifact, bytes, { flag: "wx" });
        if (digestFile(artifact) !== sha) throw new Error("The archived drawing no longer matches the recovery case pin.");
      }
    }
  }
  evidence = { ...evidence, cases: Object.fromEntries(cases), planned: Object.fromEntries(planned) };
  const manifest: Manifest = {
    schema: MANIFEST_SCHEMA,
    run_id: runId,
    created_at: earlier?.created_at ?? new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...identity,
    agent_builtin: builtin,
    request_set: { file: path.relative(REPO_ROOT, requestsFile).split(path.sep).join("/"), sha256: identity.request_set_sha256, count: all.length },
    versions: v,
    tools_served: served.tools.map((t) => ({ name: t.name, description_sha256: sha256Bytes(t.description) })),
    server_instructions: served.instructions,
    // A run folder can be added to: these cover every invocation so far.
    repeat: Math.max(options.repeat, earlier?.repeat ?? 0),
    selected: all.map((r) => r.id).filter((id) => earlier?.selected.includes(id) || requests.some((r) => r.id === id)),
    not_applicable: all.map((r) => r.id).filter((id) => earlier?.not_applicable.includes(id) || notApplicable.includes(id)),
  };
  const writeManifest = () => writeEvidenceJson(manifestPath, { ...manifest, reproducibility: evidence });
  if (!earlier) writeEvidenceJson(toolFile, toolDefinitions);
  for (const [id, input] of sources) {
    for (const kind of ["setup", "reference"] as const) {
      const bytes = input[kind];
      if (!bytes) continue;
      const file = path.join(modelsDir, `${kind}-${id}.ts`);
      if (!existsSync(file)) writeFileSync(file, bytes, { flag: "wx" });
      if (digestFile(file) !== sha256Bytes(bytes)) throw new Error(`The captured ${kind} source for ${id} changed. Restore it or use a new --run-id.`);
    }
  }
  writeManifest();

  const stateOf = (key: RunKey) => {
    const dir = runFolder(runDir, key.requestId, key.rep);
    if (!existsSync(dir)) return classifyRun(null, null);
    const file = path.join(dir, "summary.json");
    let summary: { attribution?: unknown } | null = null;
    try {
      summary = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { attribution?: unknown }) : null;
    } catch {
      summary = null;
    }
    return classifyRun(readdirSync(dir), summary);
  };
  const plan = planRuns(runKeys(requests, options.repeat), stateOf);
  const todo = plan.filter((p) => p.action !== "skip");
  // Two at a time by default: at 3 and more on Windows, script-runner processes stopped starting (0xC0000142); see README.md.
  log(`MutinyBench run ${runId}: agent ${options.agent}, ${requests.length} requests x ${options.repeat}, ${todo.length} to run (${plan.length - todo.length} finished already, ${plan.filter((p) => p.action === "restart").length} restarted from clean), ${jobs} at a time, ${options.timeLimitS} s each.`);
  if (notApplicable.length > 0) log(`Not applicable to this control: ${notApplicable.join(", ")}`);
  log(`Folder: ${runDir}`);

  // Each starting model is built once from nothing and saved; every run gets its own copy of it.
  const built = new Map<string, Promise<string>>();
  const modelText = (request: BenchRequest): Promise<string> => {
    const key = request.setup_script ? `${request.model}+setup-${request.id}` : request.model;
    let text = built.get(key);
    if (!text) {
      text = (async () => {
        const file = path.join(modelsDir, `${key}.model.json`);
        if (existsSync(file)) {
          const bytes = readFileSync(file);
          if (!Object.hasOwn(evidence.fixtures, key) || evidence.fixtures[key] !== sha256Bytes(bytes)) throw new Error("The existing starting model is not the pinned fixture.");
          return bytes.toString("utf8");
        }
        const setup = sources.get(request.id)?.setup?.toString("utf8") ?? null;
        let model = await buildModel(request.model, setup, REPO_ROOT, path.join(modelsDir, "files"));
        if (request.source_recovery?.type === "partial_ifc") {
          const { buildPartialStudio } = await import("./native-recovery-fixture");
          const native = await buildPartialStudio(model);
          model = native.model;
          writeFileSync(importBytesFile(request.id), native.ifc, { flag: "wx" });
          writeEvidenceJson(importReceiptFile(request.id), native.proof);
          evidence = { ...evidence, native_import_receipts: { ...evidence.native_import_receipts, [request.id]: digestFile(importReceiptFile(request.id)) } };
        }
        const json = JSON.stringify(model);
        writeFileSync(file, json, { flag: "wx" });
        evidence = { ...evidence, fixtures: { ...evidence.fixtures, [key]: sha256Bytes(json) } };
        writeManifest();
        return json;
      })();
      built.set(key, text);
    }
    return text;
  };

  const startedAll = Date.now();
  let next = 0;
  let done = 0;
  const byId = new Map(requests.map((r) => [r.id, r]));
  const worker = async () => {
    for (;;) {
      const item = todo[next++];
      if (!item) return;
      const request = byId.get(item.key.requestId) as BenchRequest;
      const pin = cases.get(request.id)!;
      let fixtureHash: string | null = null;
      const reference = sources.get(request.id)?.reference;
      const referenceFile = path.join(modelsDir, `reference-${request.id}.ts`);
      const summary = await runOne({
        runId,
        runDir,
        request,
        rep: item.key.rep,
        agentName: options.agent,
        commandTemplate,
        promptTemplate,
        timeLimitS: options.timeLimitS,
        approve: options.approve,
        repoRoot: REPO_ROOT,
        model: async () => {
          const bytes = await modelText(request);
          fixtureHash = sha256Bytes(bytes);
          return JSON.parse(bytes) as ModelState;
        },
        evidence: { identity_sha256: evidence.identity_sha256, case: pin, fixtureSha256: () => fixtureHash },
        ...(request.source_recovery?.type === "partial_ifc" ? { importProof: () => readImportProof(request.id) } : {}),
        stdioCommand,
        ...(reference
          ? { extraEnv: { MUTINYBENCH_REFERENCE_SCRIPT: referenceFile, ...(request.reference_preview_only === true ? { MUTINYBENCH_REFERENCE_PREVIEW_ONLY: "1" } : {}) } }
          : {}),
      });
      log(`[${++done}/${todo.length}] ${request.id} #${item.key.rep} ${(summary.wall_ms / 1000).toFixed(1)} s: ${flagWords(summary)}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, todo.length) }, worker));

  const summaries = readSummaries(runDir);
  const reader = writeReader(runDir);
  const count = (test: (s: RunSummary) => boolean) => summaries.filter(test).length;
  log(
    `Done in ${((Date.now() - startedAll) / 1000).toFixed(1)} s. ${summaries.length} runs on disk: ${count((s) => s.attribution === "agent")} ended by the agent, ${count((s) => s.attribution === "timeout")} at the time limit, ${count((s) => s.attribution === "environment")} met a fault of the environment (a script runner that didn't start, or the agent's model service stopping it), ${count((s) => s.attribution === "harness_fault")} harness faults; ` +
      `${count((s) => s.flags.applied)} applied a change, ${count((s) => s.flags.model_changed)} changed the model, ${count((s) => s.flags.replied)} replied.`,
  );
  log(`Read the traces: ${reader}   (to save notes next to them: npm run mutinybench -- read ${runId})`);
  const redo = count((s) => s.attribution === "harness_fault" || s.attribution === "environment");
  if (redo > 0) log(`${redo} runs say nothing about the agent; run the same command again to redo them.`);
  return redo > 0 ? 1 : 0;
}
