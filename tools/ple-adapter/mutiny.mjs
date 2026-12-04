// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { MAX_FILE, wireText } from "./protocol.mjs";
import { ObservedToolFailure } from "./diagnostics.mjs";

const exec = promisify(execFile);
const param = (description) => ({ type: "string", description });
const fn = (name, description, properties, required = Object.keys(properties)) => ({ type: "function", function: { name, description,
  parameters: { type: "object", additionalProperties: false, properties, required } } });
const bool = (description) => ({ type: "boolean", description });
const q = (text) => `'${text.replaceAll("'", "'\"'\"'")}'`;
const MAX_MODEL = 256 * 1024 * 1024;
const WRITE_CHUNK = MAX_FILE - 16_384;
const SLOT = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/u;

export const definitions = [
  fn("mutiny_new", "Create a fresh local Mutiny model. The resulting model stays inside this task's Mutiny session until explicitly published.",
    { model: param("New local model name, e.g. site.model.json"), example: param("Optional built-in Mutiny example name when it is a useful starting point") }, ["model"]),
  fn("mutiny_open", "Read a pinned native .model.json from the evaluator task into this task's local Mutiny session; does not accept IFC or reinterpret foreign geometry.",
    { path: param("Exact path of native input in task workspace"), model: param("New local native model name, e.g. base.model.json") }),
  fn("mutiny_edit", "Check and preview a list of native Mutiny command objects. To explicitly save to this isolated model, set apply true. No arbitrary JavaScript is executed on the harness host.",
    { model: param("A native model already in this session"), commands_json: param("JSON array of existing kernel commands, e.g. create_element"), apply: bool("True saves to the local task model after preview") }),
  fn("mutiny_inspect", "Read local model summary, model checks, or a bounded element query.",
    { model: param("Local model name"), mode: { type: "string", enum: ["info", "check", "query"] }, kind: param("Optional native kind for query") }, ["model", "mode"]),
  fn("mutiny_export", "Build an exact IFC schema supported by the pinned Mutiny runtime, or render a native sheet. Unsupported IFC4 requests are refused. Output stays here until explicitly published.",
    { model: param("Local model name"), file: param("New local file name ending in .ifc, .svg, .png, or .pdf"), sheet: param("Existing sheet number or id for a sheet render"), schema: { type: "string", enum: ["IFC4X3_ADD2", "IFC4"] } }, ["model", "file"]),
  fn("mutiny_publish", "Transfer the exact local artifact to the requested evaluator output path. Verify staged bytes before naming the final file and read back its digest.",
    { file: param("Existing local artifact name"), path: param("Requested destination path in evaluator task"), replace: bool("Explicitly replace an existing output or starter stub") }, ["file", "path"]),
];

const checkSlot = (value) => {
  const name = wireText(value, "Local filename");
  if (!SLOT.test(name) || name.includes("..")) throw new Error("Use a basename without folders or traversal.");
  return name;
};
const remotePath = (value) => {
  const path = wireText(value, "Task file path");
  if (/[\r\n]/u.test(path) || path.length > 2000) throw new Error("Use a single-line task file path.");
  return path;
};
async function exists(path) {
  try { return await lstat(path); }
  catch (error) { if (error?.code === "ENOENT") return undefined; throw error; }
}
const rawText = (value) => typeof value === "string" && value.isWellFormed();
const toJson = (output) => {
  try { return JSON.parse(output.trim()); }
  catch { return { output: output.trim().slice(0, 20_000) }; }
};

/** Local operations only accept generated declarative commands. No agent-supplied code or host shell. */
export async function makeMutinySession({ repo, task, commit }) {
  const owned = await mkdtemp(join(tmpdir(), "mutiny-ple-"));
  const local = (name) => join(owned, checkSlot(name));
  const bin = join(repo, "packages", "bim-cli", "bin", "mutiny.mjs");
  const env = { PATH: process.env.PATH ?? "", HOME: owned, TMPDIR: owned, TEMP: owned, TMP: owned };
  const created = new Set();
  const touched = new Set();
  let canWriteIfc4;
  async function fresh(file) {
    if (await exists(file)) throw new Error("Use a new local filename. Existing inputs and outputs are not overwritten.");
    return file;
  }
  async function available(name) {
    const file = local(name), stat = await exists(file);
    if (!stat?.isFile() || !created.has(file)) throw new Error("Choose an artifact explicitly created in this Mutiny session.");
    return file;
  }
  const modelName = (name) => {
    if (!checkSlot(name).endsWith(".model.json")) throw new Error("Name native files with .model.json.");
    return name;
  };
  async function native(args) {
    try {
      const { stdout } = await exec(process.execPath, [bin, ...args, "--json"], { cwd: owned, env, timeout: 110_000,
        maxBuffer: 8 * 1024 * 1024, signal: task.signal });
      return { ok: true, mutinyCommit: commit, data: toJson(stdout) };
    } catch (error) {
      if (task.signal.aborted) throw task.signal.reason;
      return { ok: false, mutinyCommit: commit, exit: typeof error.code === "number" ? error.code : null,
        message: String(error.stderr || error.stdout || "Mutiny could not finish this action.").replaceAll(owned, "<mutiny-session>").trim().slice(0, 16_000) };
    }
  }
  async function capture(result, path) {
    const file = await exists(path);
    if (!result.ok || !file?.isFile() || !file.size) return result.ok ? { ...result, ok: false, message: "Mutiny did not produce the expected local artifact." } : result;
    created.add(path);
    return { ...result, file: basename(path), bytes: file.size };
  }
  async function checkIfcBytes(path, requested) {
    const stat = await exists(path);
    if (!stat?.isFile() || !stat.size) return false;
    const file = await open(path, "r");
    try {
      const head = Buffer.alloc(Math.min(stat.size, 32768)), tail = Buffer.alloc(Math.min(stat.size, 64));
      const { bytesRead } = await file.read(head, 0, head.length, 0);
      const { bytesRead: end } = await file.read(tail, 0, tail.length, stat.size - tail.length);
      const text = head.subarray(0, bytesRead).toString("utf8");
      const schema = /FILE_SCHEMA\s*\(\(\s*'([^']+)'\s*\)\s*\)/u.exec(text)?.[1];
      return text.startsWith("ISO-10303-21;") && schema === requested &&
        tail.subarray(0, end).toString("ascii").trimEnd().endsWith("END-ISO-10303-21;");
    } finally { await file.close(); }
  }
  async function publish(args) {
    if (args.replace !== undefined && typeof args.replace !== "boolean") throw new Error("The replace flag must be a boolean.");
    const localFile = await available(args.file), path = remotePath(args.path);
    const stat = await lstat(localFile);
    if (stat.size > MAX_MODEL) throw new Error("Split this artifact. Local transfer is capped at 256 MiB.");
    const stage = `${path}.mutiny-${randomUUID()}.pending`;
    const digest = createHash("sha256");
    const file = await open(localFile, "r");
    let offset = 0;
    try {
      const buffer = Buffer.alloc(Math.min(WRITE_CHUNK, stat.size));
      while (offset < stat.size) {
        const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, stat.size - offset), offset);
        if (!bytesRead) throw new Error("The artifact was shortened during transfer.");
        const chunk = buffer.subarray(0, bytesRead);
        digest.update(chunk);
        const reply = await task.request({ type: "write_file", path: stage, content_b64: chunk.toString("base64"), append: offset !== 0 });
        if (!reply.ok) throw new Error("The evaluator did not accept the staged artifact bytes.");
        offset += bytesRead;
      }
      const sha256 = digest.digest("hex"), expected = q(sha256);
      const publishFile = args.replace === true ? "mv -T -- \"$from\" \"$target\"" : "ln -T -- \"$from\" \"$target\" || exit 17\nrm -- \"$from\"";
      const check = await task.request({ type: "exec", timeout_sec: 60, command: [
        "set -eu", `from=${q(stage)}`, `target=${q(path)}`, "sum=$(sha256sum < \"$from\")",
        `test "\${sum%% *}" = ${expected}`, publishFile, "sha256sum < \"$target\"",
      ].join("\n") });
      if (check.exit_code !== 0 || !rawText(check.output) || check.output.trim().split(/\s+/u)[0] !== sha256) {
        throw new Error("The evaluator did not confirm the expected bytes at their final path. Check destination conflicts and the local transfer.");
      }
      return { ok: true, path, sha256: `sha256:${sha256}`, bytes: offset, independentlyReopened: false, mutinyCommit: commit };
    } catch (error) {
      if (!task.signal.aborted) await task.request({ type: "exec", command: `rm -f -- ${q(stage)}`, timeout_sec: 30 }).catch(() => undefined);
      throw error;
    } finally { await file.close(); }
  }

  async function call(name, args) {
    switch (name) {
      case "mutiny_new": {
        const output = await fresh(local(modelName(args.model)));
        const ex = args.example === undefined ? [] : ["--example", checkSlot(args.example)];
        return capture(await native(["new", output, ...ex]), output);
      }
      case "mutiny_open": {
        const output = await fresh(local(modelName(args.model)));
        const { ok, truncated, content_b64 } = await task.request({ type: "read_file", path: remotePath(args.path) });
        if (!ok || truncated || typeof content_b64 !== "string") throw new Error("The evaluator did not return the complete native model.");
        const bytes = Buffer.from(content_b64, "base64");
        if (!bytes.length || bytes.length > MAX_FILE) throw new Error("This native input is empty or above the read limit.");
        await writeFile(output, bytes, { flag: "wx" });
        const result = await native(["info", output]);
        if (!result.ok) await rm(output, { force: true });
        return capture(result, output);
      }
      case "mutiny_edit": {
        const file = await available(modelName(args.model));
        if (typeof args.apply !== "boolean") throw new Error("Choose true to stage and save a local model or false to preview only.");
        const text = wireText(args.commands_json, "Commands");
        if (Buffer.byteLength(text) > 400_000) throw new Error("Split a long edit into smaller transactions.");
        const commands = JSON.parse(text);
        if (!Array.isArray(commands) || !commands.length || commands.length > 300 || commands.some((command) =>
          !command || typeof command.type !== "string" || command.type === "batch_edits")) throw new Error("Supply a bounded list of native edit commands without nested batches.");
        const script = local(`edit-${randomUUID()}.ts`);
        // All dynamic data is a JSON string literal, not a source fragment. The script host never evaluates model-authored JS.
        await writeFile(script, `import { defineScript } from "@permitzip/bim-script";\nexport default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) { ctx.label("Reviewed local task commands"); for (const command of JSON.parse(${JSON.stringify(JSON.stringify(commands))})) ctx.edit(command); } });\n`, { flag: "wx" });
        try {
          const result = await native(["run", script, "--model", file, ...(args.apply ? ["--apply"] : [])]);
          if (result.ok && args.apply && result.data.status === "saved") touched.add(file);
          return { ...result, applyRequested: args.apply, observedSaved: result.ok && touched.has(file) && result.data.status === "saved" };
        } finally { await rm(script, { force: true }); }
      }
      case "mutiny_inspect": {
        const file = await available(modelName(args.model));
        if (!["info", "check", "query"].includes(args.mode)) throw new Error("Choose info, check or query.");
        return native([args.mode, file, ...(args.mode === "query" ? ["--limit", "150", ...(args.kind ? ["--kind", checkSlot(args.kind)] : [])] : [])]);
      }
      case "mutiny_export": {
        const from = await available(modelName(args.model)), output = await fresh(local(args.file));
        if (output.endsWith(".ifc")) {
          const schema = args.schema ?? "IFC4X3_ADD2";
          if (!["IFC4X3_ADD2", "IFC4"].includes(schema)) throw new Error("Choose an exact supported IFC schema.");
          if (schema === "IFC4") {
            if (canWriteIfc4 === undefined) {
              const help = await native(["help"]);
              if (!help.ok) throw new Error("The runtime's IFC schema support could not be checked.");
              canWriteIfc4 = /--schema\s+[^\r\n]*\bIFC4\b/u.test(help.data.output ?? "");
            }
            if (!canWriteIfc4) throw new ObservedToolFailure("This Mutiny build does not provide IFC4. The native exporter writes IFC4X3_ADD2.", "unsupported_artifact");
          }
          const result = await native(["export", "ifc", from, "--out", output, ...(schema === "IFC4" ? ["--schema", schema] : [])]);
          if (!result.ok || !await checkIfcBytes(output, schema)) {
            await rm(output, { force: true });
            return result.ok ? { ...result, ok: false, message: "Export did not write the requested IFC schema and complete STEP bytes. Nothing is available to publish." } : result;
          }
          return capture({ ...result, verifiedHeaderSchema: schema }, output);
        }
        if (!/\.(?:png|svg|pdf)$/u.test(output)) throw new Error("Choose IFC, SVG, PNG or PDF export.");
        const sheet = wireText(args.sheet, "Sheet number or id");
        if (sheet.startsWith("--")) throw new Error("Supply the existing sheet's number or id.");
        return capture(await native(["render", "sheet", sheet, "--model", from, "--out", output]), output);
      }
      case "mutiny_publish": return publish(args);
      default: throw new Error("That Mutiny operation does not exist.");
    }
  }
  return { definitions, call, dispose: () => rm(owned, { recursive: true, force: true }) };
}
