import { spawn } from "node:child_process";
import path from "node:path";

/**
 * `mutiny serve <file>`: the local dev server (packages/bim-devserver, what
 * `npm run demo` starts) on one model file, in a child process. The dev
 * server reads the file at start and writes Main back to it after each edit
 * (BIM_DEV_MODEL_FILE); this only starts it, passes its log on, and stops it.
 */

export interface DevServerRequest {
  readonly repoRoot: string;
  readonly file: string;
  readonly port: number;
  /** Serve only the model (for `mutinybim-mcp --model-server`), not the editor. */
  readonly editor: boolean;
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
  /** Resolves when the server should stop. */
  readonly untilStopped: Promise<void>;
}

/** Runs the dev server on the file until it stops by itself or `untilStopped` resolves; resolves with an exit code (0: stopped as asked). */
export function serveModelFile(request: DevServerRequest): Promise<number> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    BIM_DEV_MODEL_FILE: path.resolve(request.file),
    BIM_DEV_PORT: String(request.port),
    // A model file on this computer: only this computer reaches it, unless the person says otherwise.
    BIM_DEV_BIND_HOST: process.env.BIM_DEV_BIND_HOST ?? "127.0.0.1",
    ...(request.editor ? {} : { BIM_DEV_EDITOR: "off" }),
  };
  delete env.BIM_DEV_MODEL;
  const server = path.join(request.repoRoot, "packages/bim-devserver/src/server.ts");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", server], { cwd: request.repoRoot, env, stdio: ["ignore", "pipe", "pipe"] });
    let stopping = false;
    const lines = (write: (line: string) => void) => {
      let rest = "";
      return (chunk: Buffer) => {
        const parts = (rest + chunk.toString("utf8")).split(/\r?\n/);
        rest = parts.pop() ?? "";
        for (const line of parts) write(line);
      };
    };
    child.stdout.on("data", lines(request.stdout));
    child.stderr.on("data", lines(request.stderr));
    child.once("error", reject);
    // Ctrl+C reaches the dev server too, and it may stop before we ask it to: that is a stop as asked.
    child.once("exit", (code, signal) => resolve(stopping || signal ? 0 : (code ?? 1)));
    void request.untilStopped.then(() => {
      stopping = true;
      child.kill();
    });
  });
}
