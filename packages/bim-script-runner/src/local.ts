import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RUNNER_CONTRACT, type RunnerLimits, type ScriptRunRequest, type ScriptRunResult, type ScriptRunner } from "@permitzip/bim-script";
import { buildScriptRunner } from "./build";
import { superviseRun } from "./supervisor";
import { RUNNER_RESULT_SCHEMA, toScriptRunResult } from "./result";

/**
 * The script runner on this computer, for one person running their own
 * scripts (a laptop, a local MutinyBIM tool server). Each run is a fresh Node
 * process started by the supervisor with Node's permission model (it reads
 * only its own bundle; no file writes, child processes, worker threads,
 * addons or WASI), an empty environment and the kit's caps (1 GB, 30 s,
 * 2 MB). The script is evaluated in a context that holds only the kit.
 *
 * LOCAL ONLY. Node's permission model does not cover sockets, so a hostile
 * script that escapes its context could reach the network. Never host other
 * people's scripts with this runner: run the same two files on a sealed
 * machine with a deny-all network instead.
 */
export interface LocalScriptRunnerOptions {
  /** The checkout holding `packages/` (the runner bundles from its sources). */
  readonly repoRoot: string;
  /** Where the two bundled files go; default a fresh temporary directory. */
  readonly outDir?: string;
  readonly tsconfig?: string | null;
  /** The opt-in add-ons the child carries (`buildScriptRunner`); default: `MUTINYBIM_OPT_IN_ADDONS`. */
  readonly optInAddOns?: readonly string[];
  readonly limits?: RunnerLimits;
  /** The Node binary for the script process (default: this one). */
  readonly nodePath?: string;
}

export type LocalRunnerAvailability = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Node 22 or later: the permission model the child is started with. */
const MIN_NODE_MAJOR = 22;

/** The folder a runner builds its files into when it isn't given one: `<temp>/mutinybim-script-runner-XXXXXX/lib`. */
const FOLDER_PREFIX = "mutinybim-script-runner-";
/** A runner folder older than this was left by a process that ended without removing it (killed, or the computer turned off). */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
/** On Windows a file a script process had open can stay locked a moment after it ends: removal retries briefly. */
const REMOVE = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;

/** The folders this process's runners built into, removed when it exits. */
const BUILT_FOLDERS = new Set<string>();
let removesOnExit = false;
let sweptStale = false;

function removeFolder(folder: string): void {
  try {
    rmSync(folder, REMOVE);
  } catch (err) {
    console.error("[script-runner] a runner folder couldn't be removed", { folder, err });
  }
}

function track(folder: string): void {
  BUILT_FOLDERS.add(folder);
  if (removesOnExit) return;
  removesOnExit = true;
  // One listener for every runner in the process. An uncaught error and process.exit() end through it too; a killed process doesn't, and the sweep covers that.
  process.once("exit", () => {
    for (const built of BUILT_FOLDERS) removeFolder(built);
    BUILT_FOLDERS.clear();
  });
}

/**
 * Once per process, in the background: removes the runner folders in the
 * temporary folder that are more than a day old, left by processes that were
 * killed before they could remove their own. A runner still running whose
 * files are gone builds them again (`LocalScriptRunner.run`).
 */
function sweepStale(base: string): void {
  if (sweptStale) return;
  sweptStale = true;
  const cutoff = Date.now() - STALE_AFTER_MS;
  let names: string[];
  try {
    names = readdirSync(base).filter((name) => name.startsWith(FOLDER_PREFIX));
  } catch (err) {
    console.error("[script-runner] the temporary folder couldn't be read for old runner folders", { base, err });
    return;
  }
  void (async () => {
    for (const name of names) {
      const folder = join(base, name);
      try {
        const info = statSync(folder);
        if (!info.isDirectory() || info.mtimeMs > cutoff || BUILT_FOLDERS.has(realpathSync(folder))) continue;
        await rm(folder, REMOVE);
      } catch (err) {
        console.error("[script-runner] an old runner folder couldn't be removed", { folder, err });
      }
    }
  })();
}

export class LocalScriptRunner implements ScriptRunner {
  readonly id = "local-process";
  readonly limits: RunnerLimits;
  private built: Promise<{ readonly runner: string; readonly child: string }> | null = null;
  /** The temporary folder this runner made for its files (never an `outDir` it was given), or null. */
  private folder: string | null = null;

  constructor(private readonly options: LocalScriptRunnerOptions) {
    this.limits = options.limits ?? RUNNER_CONTRACT;
  }

  async availability(): Promise<LocalRunnerAvailability> {
    const major = Number(process.versions.node.split(".")[0]);
    if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) return { ok: false, reason: `scripts need Node ${MIN_NODE_MAJOR} or later (this is ${process.versions.node})` };
    try {
      await this.files();
      return { ok: true };
    } catch (err) {
      console.error("[script-runner] the local runner couldn't be built", err);
      return { ok: false, reason: `the local script runner couldn't be built (${err instanceof Error ? err.message : String(err)})` };
    }
  }

  private files(): Promise<{ readonly runner: string; readonly child: string }> {
    if (!this.built) {
      let out = this.options.outDir;
      if (out === undefined) {
        const base = tmpdir();
        sweepStale(base);
        const folder = realpathSync(mkdtempSync(join(base, FOLDER_PREFIX)));
        this.folder = folder;
        track(folder);
        out = join(folder, "lib");
      }
      const { tsconfig, optInAddOns } = this.options;
      this.built = buildScriptRunner(out, this.options.repoRoot, { ...(tsconfig === undefined ? {} : { tsconfig }), ...(optInAddOns === undefined ? {} : { optInAddOns }) }).catch((err: unknown) => {
        this.built = null;
        throw err;
      });
    }
    return this.built;
  }

  /**
   * Removes the temporary folder this runner built its files into (never an
   * `outDir` it was given). The folder goes when the process exits anyway;
   * a host that makes many runners calls this when it is done with one. A
   * later run builds the files again.
   */
  dispose(): void {
    const folder = this.folder;
    this.folder = null;
    this.built = null;
    if (!folder) return;
    BUILT_FOLDERS.delete(folder);
    removeFolder(folder);
  }

  async run(request: ScriptRunRequest): Promise<ScriptRunResult> {
    const started = performance.now();
    const ms = () => Math.round(performance.now() - started);
    let childFile: string;
    try {
      childFile = (await this.files()).child;
      if (!existsSync(childFile)) {
        // Removed from under a long-running process (a temporary-folder cleaner, or another process's sweep): build again.
        this.dispose();
        childFile = (await this.files()).child;
      }
    } catch (err) {
      console.error("[script-runner] the local runner couldn't be built", err);
      return { ok: false, code: "runner_error", message: `the local script runner couldn't be built (${err instanceof Error ? err.message : String(err)})`, ms: ms() };
    }
    const supervised = await superviseRun({ source: request.source, scriptHash: request.scriptHash, values: request.values, slice: request.slice }, { nodePath: this.options.nodePath ?? process.execPath, childFile, limits: this.limits });
    const line = RUNNER_RESULT_SCHEMA.safeParse(supervised);
    if (!line.success) {
      console.error("[script-runner] the supervisor's answer isn't a run result", { issues: line.error.issues.slice(0, 3) });
      return { ok: false, code: "runner_error", message: "the script runner's answer isn't a run result", ms: ms() };
    }
    return toScriptRunResult(line.data, ms);
  }
}
