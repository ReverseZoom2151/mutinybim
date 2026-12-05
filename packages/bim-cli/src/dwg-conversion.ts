// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { canonicalJson, drawingBytesMatch, drawingReceiptMatches, intakeDrawing, MAX_DRAWING_BYTES, type DrawingIntakeReceipt, type DrawingSourceInput } from "@permitzip/bim-kernel";
import type { MutinyIo } from "./cli";

type Io = Pick<MutinyIo, "readFile" | "readFileIfExists" | "writeNewFile" | "stdout" | "stderr">;
type Source = Omit<DrawingSourceInput, "format">;
type Adapter = { readonly executable: string; readonly sha256: string; readonly name: string; readonly version: string;
  readonly versionArgs: readonly string[]; readonly args: readonly string[]; readonly files: readonly { readonly path: string; readonly sha256: string }[] };
type SourceInventory = { readonly dwgSha256: string; readonly units: string | null; readonly layers: readonly string[]; readonly reportedBy: string };
const exec = promisify(execFile);
const digest = (data: string | Uint8Array) => `sha256:${createHash("sha256").update(data).digest("hex")}`;
const encode = (value: string) => new TextEncoder().encode(value);
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const text = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const fileTokens = { "{input}": "input", "{output}": "output", "{inputDir}": "inputDir", "{outputDir}": "outputDir" } as const;
const sha = (value: unknown, what: string): string => {
  if (typeof value !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(value)) throw new Error(`${what} needs an exact sha256 digest.`);
  return value;
};
const name = (value: unknown, what: string, limit = 512): string => {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error(`${what} is empty, too long or contains a control character.`);
  return value;
};
const argsOf = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.length > 32) throw new Error("Specify an explicit converter argument list with at most 32 entries.");
  return (value as unknown[]).map((arg) => name(arg, "Converter argument", 2048));
};
const pathOf = (value: unknown): string => {
  const path = name(value, "Adapter file path", 2048);
  if (!isAbsolute(path)) throw new Error("Use an explicit absolute path to each trusted local adapter file.");
  return path;
};

function sourceOf(value: unknown): Source {
  if (!isRecord(value) || (value.status !== "current" && value.status !== "received" && value.status !== "reference" && value.status !== "superseded")) {
    throw new Error("Specify the source's document key, revision, discipline, name and issue status.");
  }
  return { key: name(value.key, "Document key", 160), revision: name(value.revision, "Document revision", 80),
    discipline: name(value.discipline, "Document discipline", 80), name: name(value.name, "Document name", 200), status: value.status };
}

function profileOf(value: unknown): { readonly source: Source; readonly adapter: Adapter } {
  if (!isRecord(value) || value.schema !== "mutiny-dwg-adapter/v1" || !isRecord(value.adapter)) throw new Error("Select a mutiny-dwg-adapter/v1 local profile.");
  const { adapter } = value;
  const args = argsOf(adapter.args), versionArgs = argsOf(adapter.versionArgs);
  const count = (values: readonly string[], a: string, b: string) => values.filter((x) => x === a || x === b).length;
  if (count(args, "{input}", "{inputDir}") !== 1 || count(args, "{output}", "{outputDir}") !== 1 || versionArgs.some((arg) => Object.hasOwn(fileTokens, arg))) {
    throw new Error("Use one input and one output scratch placeholder in the converter arguments, and neither in the version arguments.");
  }
  if (!Array.isArray(adapter.files) || adapter.files.length > 16) throw new Error("List up to 16 pinned local adapter files, or use an empty list.");
  const executable = pathOf(adapter.executable);
  const files = (adapter.files as unknown[]).map((file) => {
    if (!isRecord(file)) throw new Error("Give a path and sha256 for each local adapter file.");
    return { path: pathOf(file.path), sha256: sha(file.sha256, "Adapter file") };
  });
  if (new Set([executable, ...files.map((file) => file.path)]).size !== files.length + 1) throw new Error("Specify each local adapter file only once.");
  return { source: sourceOf(value.source), adapter: { name: name(adapter.name, "Adapter name", 100), executable, sha256: sha(adapter.sha256, "Executable"), files,
    version: name(adapter.version, "Adapter version", 200), versionArgs, args } };
}

function inventoryOf(value: unknown, inputSha: string): SourceInventory {
  if (!isRecord(value) || value.schema !== "mutiny-dwg-source-inventory/v1" || value.dwgSha256 !== inputSha || !Array.isArray(value.layers)
    || value.layers.length > 2000) throw new Error("The separate source inventory must describe this exact DWG and list at most 2,000 declared layers.");
  return { dwgSha256: inputSha, units: value.units === null ? null : name(value.units, "Reported source unit", 25),
    layers: (value.layers as unknown[]).map((layer) => name(layer, "Reported source layer", 256)), reportedBy: name(value.reportedBy, "Source inspection method", 200) };
}

export function prepareDwgConversion(bytes: Uint8Array, profileValue: unknown, sourceInventory?: unknown) {
  const signature = new TextDecoder("ascii").decode(bytes.subarray(0, 6));
  if (bytes.length < 32 || bytes.length > MAX_DRAWING_BYTES || !/^AC10\d\d$/u.test(signature)) throw new Error("Choose a local DWG with a recognizable header, no larger than 16 MiB.");
  const profile = profileOf(profileValue);
  const dwgSha256 = digest(bytes);
  const inventory = sourceInventory === undefined ? null : inventoryOf(sourceInventory, dwgSha256);
  const body = {
    schema: "mutiny-dwg-conversion-job/v1" as const, original: { signature, dwgSha256, byteLength: bytes.length }, source: profile.source,
    adapter: { name: profile.adapter.name, version: profile.adapter.version, sha256: profile.adapter.sha256,
      profileSha256: digest(canonicalJson(profile.adapter)), dependencySha256: profile.adapter.files.map((file) => file.sha256) }, inventory,
  };
  return { preview: { ...body, approvalId: digest(canonicalJson(body)) }, adapter: profile.adapter };
}

async function fileDigest(file: string): Promise<string> {
  const status = await lstat(await realpath(file));
  if (!status.isFile() || status.size > 1024 * 1024 * 1024) throw new Error("A pinned adapter path is not a bounded regular file.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return `sha256:${hash.digest("hex")}`;
}

async function verifyFiles(adapter: Adapter) {
  for (const file of [{ path: adapter.executable, sha256: adapter.sha256 }, ...adapter.files]) {
    if (await fileDigest(file.path) !== file.sha256) throw new Error("The approved converter executable or a pinned adapter file has changed.");
  }
}

async function launch(adapter: Adapter, args: readonly string[], dir: string, phase: string) {
  try { return await exec(adapter.executable, [...args], { cwd: dir, timeout: phase === "version" ? 15_000 : 120_000, maxBuffer: 65_536, windowsHide: true, shell: false }); }
  catch { throw new Error(`The approved local converter did not finish its ${phase} step. Check its installation, licence and profile on this computer.`); }
}

async function convert(bytes: Uint8Array, adapter: Adapter) {
  await verifyFiles(adapter);
  const root = await realpath(tmpdir());
  const dir = await mkdtemp(join(root, "mutiny-dwg-"));
  const within = relative(root, dir);
  if (dirname(dir) !== root || !within.startsWith("mutiny-dwg-") || within.includes(sep)) throw new Error("Could not establish a private conversion folder.");
  try {
    const version = await launch(adapter, adapter.versionArgs, dir, "version");
    if (version.stdout.trim() !== adapter.version) throw new Error("The local converter version did not match the approved profile.");
    await verifyFiles(adapter);
    const inputDir = join(dir, "in"), outputDir = join(dir, "out");
    await mkdir(inputDir); await mkdir(outputDir);
    const input = join(inputDir, "source.dwg"), output = join(outputDir, "source.dxf");
    await writeFile(input, bytes, { flag: "wx" });
    const scratch = { input, output, inputDir, outputDir };
    const work = await launch(adapter, adapter.args.map((arg) => Object.hasOwn(fileTokens, arg) ? scratch[fileTokens[arg as keyof typeof fileTokens]] : arg), dir, "conversion");
    await verifyFiles(adapter);
    const status = await lstat(output).catch(() => null);
    if (!status?.isFile() || status.size === 0 || status.size > MAX_DRAWING_BYTES) throw new Error("The converter did not produce one supported, bounded text DXF.");
    const result = await readFile(output);
    return { bytes: result, adapterWarnings: work.stderr.trim().length > 0 };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function coverage(inventory: SourceInventory | null, receipt: DrawingIntakeReceipt) {
  const lookup = (values: readonly string[]) => new Map(values.map((layer) => [layer.normalize("NFC").toUpperCase(), layer]));
  const before = lookup(inventory?.layers ?? []), after = lookup(receipt.layers);
  return {
    comparedUsing: inventory?.reportedBy ?? null, originalUnit: inventory?.units ?? null, dxfUnit: receipt.source.units,
    unitAssessment: !inventory?.units || !receipt.source.units ? "unknown" : inventory.units === receipt.source.units ? "same" : "changed",
    layersAbsentFromDxf: inventory ? [...before].filter(([key]) => !after.has(key)).map(([, layer]) => layer).sort() : null,
    layersAddedInDxf: inventory ? [...after].filter(([key]) => !before.has(key)).map(([, layer]) => layer).sort() : null,
    layerAssessment: inventory ? "claimed-source-versus-intake" : "unknown",
    dxfLayers: receipt.layers,
    warnings: [
      ...receipt.warnings,
      "The DWG header and bytes were pinned, not independently decoded by Mutiny. Layer or unit agreement does not prove geometry or annotation fidelity.",
      ...(inventory ? [] : ["No separate DWG layer/unit inventory was supplied, so differences are unknown."]),
    ],
  };
}

const USAGE = `mutiny cad convert preview <original.dwg> --profile <local.json> [--inventory <source.json>]
  mutiny cad convert run <original.dwg> --profile <local.json> --accept <approvalId> --out <new-pinned-drawing.json> [--inventory <source.json>]
  mutiny cad convert extract <pinned-drawing.json> --out <new.dxf>
Runs only a separately installed local converter you approve. Does not read DWG in the browser or mutate the source file.`;

export async function runCadConversion(args: readonly string[], io: Io): Promise<number> {
  const [action, file, ...params] = args;
  if (!action || ["help", "-h", "--help"].includes(action)) { io.stdout(USAGE); return 0; }
  const allowed = action === "preview" ? ["profile", "inventory"] : action === "run" ? ["profile", "inventory", "accept", "out"] : action === "extract" ? ["out"] : [];
  if (!allowed.length || !file || file.startsWith("--")) { io.stderr(USAGE); return 2; }
  const options = new Map<string, string>();
  const required = (key: string) => { const val = options.get(key); if (!val) throw new Error(`The conversion needs --${key}.`); return val; };
  try {
    for (let i = 0; i < params.length; i += 2) {
      const flag = params[i] ?? "", key = flag.slice(2), val = params[i + 1];
      if (!flag.startsWith("--") || !allowed.includes(key) || options.has(key) || !val || val.startsWith("--")) throw new Error(`Unknown, missing or repeated conversion option: ${flag}`);
      options.set(key, val);
    }
    const readJson = async (path: string): Promise<unknown> => JSON.parse(text(await io.readFile(path))) as unknown;
    if (action === "extract") {
      const pkg = await readJson(file);
      if (!isRecord(pkg) || !isRecord(pkg.receipt) || !isRecord(pkg.receipt.source) || !Array.isArray(pkg.receipt.features)
        || !isRecord(pkg.conversion) || pkg.conversion.schema !== "mutiny-dwg-conversion-result/v1" || !isRecord(pkg.conversion.job) || typeof pkg.bytes !== "string"
        || pkg.bytes.length > Math.ceil(MAX_DRAWING_BYTES / 3) * 4) throw new Error("Select a stored DWG conversion package.");
      const { id, ...conversion } = pkg.conversion;
      const bytes = Buffer.from(pkg.bytes, "base64"), receipt = pkg.receipt as unknown as DrawingIntakeReceipt;
      if (id !== digest(canonicalJson(conversion)) || conversion.outputDigest !== digest(bytes) || conversion.outputReceiptId !== receipt.id
        || receipt.source.format !== "dxf" || !drawingReceiptMatches(receipt) || !drawingBytesMatch(receipt, bytes)) throw new Error("The stored conversion package does not match the exact emitted DXF.");
      if (!io.writeNewFile) throw new Error("Use a local host that can save to a new file without overwriting.");
      await io.writeNewFile(required("out"), bytes);
      io.stdout(json({ status: "extracted", outputDigest: conversion.outputDigest }));
      return 0;
    }
    const original = await io.readFile(file), inventoryFile = options.get("inventory");
    const job = prepareDwgConversion(original, await readJson(required("profile")), inventoryFile ? await readJson(inventoryFile) : undefined);
    if (action === "preview") { io.stdout(json(job.preview)); return 0; }
    if (required("accept") !== job.preview.approvalId) throw new Error("The DWG, profile or witness changed. Review the exact local converter job first.");
    const out = required("out");
    if (!io.writeNewFile || await io.readFileIfExists(out) !== null) throw new Error("Name a new conversion package. Existing files are never replaced.");
    const result = await convert(original, job.adapter);
    if (digest(await io.readFile(file)) !== job.preview.original.dwgSha256) throw new Error("The original DWG changed while the converter ran. It was not accepted.");
    const drawing = await intakeDrawing({ source: { ...job.preview.source, format: "dxf" }, bytes: result.bytes }, { async savePinnedDrawing() {} });
    const conversion = { schema: "mutiny-dwg-conversion-result/v1" as const, job: job.preview, outputDigest: drawing.source.digest,
      outputReceiptId: drawing.id, adapterEmittedStderr: result.adapterWarnings, coverage: coverage(job.preview.inventory, drawing) };
    const sealed = { ...conversion, id: digest(canonicalJson(conversion)) };
    await io.writeNewFile(out, encode(json({ receipt: drawing, bytes: Buffer.from(result.bytes).toString("base64"), references: [], conversion: sealed })));
    io.stdout(json(sealed));
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
