#!/usr/bin/env node
// mutiny: work with a MutinyBIM model file without the editor (run `mutiny help`).
// Scripts run in a local process with your own permissions, as mutinybim-script
// and `npm run example` run them: run only scripts you trust. Nothing here is a
// sealed runner for other people's scripts.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

register();

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const { runMutiny } = await import(new URL("../src/cli.ts", import.meta.url).href);
const { writeLocalFile } = await import("@permitzip/bim-sync/local-model-file");
// The add-on tool families are on the `mutiny mcp` server but off unless --packs names them, as in mutinybim-mcp.
const packs = await import(new URL("../../bim-mcp-packs/src/local.ts", import.meta.url).href).catch(() => null);
const packsFor = packs?.localToolPacks ? (host, dir) => [packs.localToolPacks(host, dir)] : undefined;

const io = {
  repoRoot,
  packsFor,
  readFile: async (file) => new Uint8Array(await readFile(file)),
  readFileIfExists: async (file) => {
    try {
      return new Uint8Array(await readFile(file));
    } catch (err) {
      if (err && (err.code === "ENOENT" || err.code === "EISDIR")) return null;
      throw err;
    }
  },
  writeFile: writeLocalFile,
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
  untilStopped: () =>
    new Promise((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    }),
  serveEditor: (file, port) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "packages/bim-devserver/src/server.ts"], {
      cwd: repoRoot,
      env: {
        ...process.env,
        BIM_DEV_MODEL_FILE: path.resolve(file),
        BIM_DEV_PORT: String(port),
        BIM_DEV_EDITOR: "lazy",
        BIM_DEV_AUTHORITY_URL: "",
        BIM_DEV_NATIVE_SIGNIN: "0",
      },
      stdio: ["ignore", "pipe", "inherit", "ipc"],
      windowsHide: true,
    });
    child.stdout.pipe(process.stderr, { end: false });
    let stopping = false;
    const stop = () => {
      stopping = true;
      child.kill();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    child.once("error", reject);
    child.once("close", (code) => {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      resolve(stopping ? 0 : (code ?? 1));
    });
  }),
};

process.exitCode = await runMutiny(process.argv.slice(2), io);
// The tool server and the script runner leave handles open; the command is done.
// Wait for both pipes to flush before exiting, including a large JSON answer.
await Promise.all([process.stdout, process.stderr].map((stream) =>
  new Promise((resolve, reject) => stream.write("", (err) => err ? reject(err) : resolve())),
));
process.exit(process.exitCode);
