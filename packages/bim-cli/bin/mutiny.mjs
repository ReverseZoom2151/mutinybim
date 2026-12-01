#!/usr/bin/env node
// mutiny: work with a MutinyBIM model file without the editor (run `mutiny help`).
// Scripts run in a local process with your own permissions, as mutinybim-script
// and `npm run example` run them: run only scripts you trust. Nothing here is a
// sealed runner for other people's scripts.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

register();

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const { runMutiny } = await import(new URL("../src/cli.ts", import.meta.url).href);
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
  writeFile: async (file, bytes) => {
    await mkdir(path.dirname(path.resolve(file)), { recursive: true });
    await writeFile(file, bytes);
  },
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
  untilStopped: () =>
    new Promise((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    }),
};

process.exitCode = await runMutiny(process.argv.slice(2), io);
// The tool server and the script runner leave handles open; the command is done.
process.exit(process.exitCode);
