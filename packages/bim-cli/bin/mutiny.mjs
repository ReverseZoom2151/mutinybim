#!/usr/bin/env node
// mutiny: work with a MutinyBIM model file without the editor (run `mutiny help`).
// Scripts run in a local process with your own permissions, as mutinybim-script
// and `npm run example` run them: run only scripts you trust. Nothing here is a
// sealed runner for other people's scripts.
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { doctorReport, runtimeCheck } from "./doctor-report.mjs";

const argv = process.argv.slice(2);
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
async function doctor(args) {
  const json = args.includes("--json");
  const files = args.filter((arg) => arg !== "--json");
  if (files.length > 1 || files.some((arg) => arg.startsWith("--"))) {
    process.stderr.write("usage: mutiny doctor [<file>] [--json]\n");
    return 2;
  }
  const node = runtimeCheck(process.versions.node);
  /** @type {Awaited<ReturnType<import("../src/doctor.ts").inspectLocalInstall>>} */
  let checks;
  if (node.status === "ok") {
    try {
      const { register } = await import("tsx/esm/api");
      register();
      const { inspectLocalInstall, MAX_DOCTOR_MODEL_BYTES } = await import(new URL("../src/doctor.ts", import.meta.url).href);
      // Check the main CLI, too, not just the doctor's imports.
      await import(new URL("../src/cli.ts", import.meta.url).href);
      checks = await inspectLocalInstall((file) => readDoctorFile(file, MAX_DOCTOR_MODEL_BYTES), files[0]);
    } catch {
      checks = [
        { id: "cli", status: "failed", message: "The local CLI dependencies could not load. Reinstall the workspace dependencies or the CLI package and its peers." },
        { id: "model", status: "skipped", message: "The CLI could not start." },
      ];
    }
  } else {
    checks = [
      { id: "cli", status: "skipped", message: "Not loaded on this Node version." },
      { id: "model", status: "skipped", message: "The CLI could not start." },
    ];
  }
  const result = doctorReport([node, ...checks], json);
  process.stdout.write(`${result.text}\n`);
  return result.code;
}

async function main() {
  if (argv[0] === "doctor") return doctor(argv.slice(1));
  const { register } = await import("tsx/esm/api");
  register();
  const { runMutiny } = await import(new URL("../src/cli.ts", import.meta.url).href);
  // The add-on tool families are off unless --packs names them.
  const packs = await import(new URL("../../bim-mcp-packs/src/local.ts", import.meta.url).href).catch(() => null);
  const packsFor = packs?.localToolPacks ? (host, dir) => [packs.localToolPacks(host, dir)] : undefined;
  return runMutiny(argv, {
    repoRoot,
    packsFor,
    readFile: async (file) => new Uint8Array(await readFile(file)),
    readFileIfExists: readOptional,
    writeFile: async (file, bytes) => {
      const dir = path.dirname(path.resolve(file));
      await mkdir(dir, { recursive: true });
      const temp = path.join(dir, `.${randomUUID()}.tmp`);
      try {
        await writeFile(temp, bytes, { flag: "wx", flush: true });
        await rename(temp, file);
      } finally {
        await rm(temp, { force: true });
      }
    },
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    untilStopped: () =>
      new Promise((resolve) => {
        process.once("SIGINT", resolve);
        process.once("SIGTERM", resolve);
      }),
  });
}
async function readOptional(file) {
  try {
    return new Uint8Array(await readFile(file));
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "EISDIR")) return null;
    throw err;
  }
}
/** Bound the read of both the selected model and the local writer's previous-save sidecar. */
async function readDoctorFile(file, limit) {
  let handle;
  try { handle = await open(file, "r"); }
  catch (err) {
    if (err?.code === "ENOENT" || err?.code === "EISDIR") return null;
    throw err;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return null;
    if (info.size > limit) throw new RangeError("model inspection byte limit");
    const bytes = new Uint8Array(info.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size !== info.size) throw new Error("model changed while it was read");
    return bytes.subarray(0, size);
  } finally { await handle.close(); }
}
process.exitCode = await main();
// The tool server and the script runner leave handles open; the command is done.
// Wait for both pipes to flush before exiting, including a large JSON answer.
await Promise.all([process.stdout, process.stderr].map((stream) =>
  new Promise((resolve, reject) => stream.write("", (err) => err ? reject(err) : resolve())),
));
process.exit(process.exitCode);
