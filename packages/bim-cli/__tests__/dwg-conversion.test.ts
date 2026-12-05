/** @jest-environment node */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runMutiny, type MutinyIo } from "../src/cli";
import { prepareDwgConversion } from "../src/dwg-conversion";

const hash = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const profileSchema = "mutiny-dwg-adapter/v1";
const from = { key: "A/A02", name: "Synthetic drawing", discipline: "architecture", revision: "02", status: "current" } as const;
const dwg = Buffer.from("AC1015\0\0\0\0\0\0\0\0\0\0\0\0 synthetic original, not a CAD model");
const dxf = [0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 4, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
  0, "LINE", 8, "Walls", 10, 0, 20, 1, 11, 11, 21, 21, 0, "ENDSEC", 0, "EOF", ""].join("\n");

test("exact local packages pin true process results and distinguish unknown source claims", async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "mutiny-dwg-proof-"));
  const at = (name: string) => path.join(tmp, name);
  const adapter = at("synthetic adapter.mjs"), original = at("original.dwg"), marker = at("process-ran"), output = at("pinned.json"), profile = at("profile.json");
  const shim = `
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
const [action, inputDir, outputDir] = process.argv.slice(2);
await writeFile(${JSON.stringify(marker)}, "local adapter ran", { flag: "a" });
if (action === "version") { console.log("Evidence adapter 1.0"); }
else {
  const source = await readFile(path.join(inputDir, "source.dwg"));
  if (source.toString("utf8") !== ${JSON.stringify(dwg.toString("utf8"))}) process.exit(8);
  await writeFile(path.join(inputDir, "source.dwg"), "converter changed its scratch copy");
  await writeFile(path.join(outputDir, "source.dxf"), ${JSON.stringify(dxf)});
  console.error("Synthetic converter has a note");
}
`;
  const opts = { schema: profileSchema, source: from, adapter: { name: "Synthetic exact-process control", version: "Evidence adapter 1.0",
    executable: process.execPath, sha256: hash(await readFile(process.execPath)), args: [adapter, "convert", "{inputDir}", "{outputDir}"],
    versionArgs: [adapter, "version"], files: [{ path: adapter, sha256: hash(Buffer.from(shim)) }] } };
  const inventory = { schema: "mutiny-dwg-source-inventory/v1", dwgSha256: hash(dwg), units: "ft", layers: ["WALLS", "Schedule"], reportedBy: "Independent fixture author" };
  const out: string[] = [], err: string[] = [];
  const io: MutinyIo = {
    repoRoot: ".", readFile, async readFileIfExists(f) { return readFile(f).catch((e: NodeJS.ErrnoException) => e.code === "ENOENT" ? null : Promise.reject(e)); },
    async writeFile() { throw new Error("Unexpected overwrite"); }, async writeNewFile(f, bytes) { await writeFile(f, bytes, { flag: "wx" }); },
    stdout: (data) => out.push(data), stderr: (data) => err.push(data),
  };
  const run = (action: string, ...args: string[]) => runMutiny(["cad", "convert", action, ...args], io);
  async function saveProfile(value = opts) { await writeFile(profile, JSON.stringify(value)); }
  try {
    await Promise.all([writeFile(adapter, shim), writeFile(original, dwg), saveProfile()]);
    expect(await run("preview", original, "--profile", profile)).toBe(0);
    const pending = JSON.parse(out.at(-1)!);
    expect(pending).toMatchObject({ original: { signature: "AC1015", dwgSha256: hash(dwg) }, inventory: null });
    expect(JSON.stringify(pending)).not.toContain(tmp);
    expect(await io.readFileIfExists(marker)).toBeNull();
    expect(await run("run", original, "--profile", profile, "--accept", hash(Buffer.from("stale")), "--out", output)).toBe(1);
    expect(err.at(-1)).toContain("Review");
    expect(await io.readFileIfExists(marker)).toBeNull();
    await writeFile(at("source.json"), JSON.stringify(inventory));
    const witness = ["--inventory", at("source.json")];
    expect(await run("preview", original, "--profile", profile, ...witness)).toBe(0);
    const approved = JSON.parse(out.at(-1)!);
    expect(approved.approvalId).not.toBe(pending.approvalId);
    const command = [original, "--profile", profile, "--accept", approved.approvalId, "--out", output, ...witness];
    await writeFile(adapter, shim + "\n// wrong script identity");
    expect(await run("run", ...command)).toBe(1);
    expect(err.at(-1)).toContain("pinned adapter file has changed");
    expect(await io.readFileIfExists(marker)).toBeNull();
    await writeFile(adapter, shim);
    expect(await run("run", ...command)).toBe(0);
    expect(await readFile(original)).toEqual(dwg);
    expect((await readFile(marker, "utf8")).match(/adapter ran/gu)).toHaveLength(2);
    expect(await run("run", ...command)).toBe(1);
    expect(err.at(-1)).toContain("Existing files");
    const pkg = JSON.parse(await readFile(output, "utf8"));
    expect(pkg).toMatchObject({ receipt: { source: { key: from.key, units: "mm", format: "dxf" }, features: [{ layer: "Walls" }] },
      bytes: Buffer.from(dxf).toString("base64"), conversion: { job: approved, outputDigest: hash(Buffer.from(dxf)), adapterEmittedStderr: true,
        coverage: { dxfUnit: "mm", originalUnit: "ft", unitAssessment: "changed", layersAbsentFromDxf: ["Schedule"], layersAddedInDxf: [] } } });
    expect(await run("extract", output, "--out", at("new.dxf"))).toBe(0);
    expect(await readFile(at("new.dxf"), "utf8")).toBe(dxf);
    expect(await run("extract", output, "--out", original)).toBe(1);
    await writeFile(at("tampered.json"), JSON.stringify({ ...pkg, bytes: Buffer.from("changed").toString("base64") }));
    expect(await run("extract", at("tampered.json"), "--out", at("no.dxf"))).toBe(1);
    expect(err.at(-1)).toContain("does not match");
    expect(await io.readFileIfExists(at("no.dxf"))).toBeNull();
    expect(await readFile(original)).toEqual(dwg);
    expect(await run("run", original, "--profile", profile, "--accept", pending.approvalId, "--out", at("without-witness.json"))).toBe(0);
    const withNoWitness = JSON.parse(out.at(-1)!);
    expect(withNoWitness).toMatchObject({ outputDigest: pkg.conversion.outputDigest,
      coverage: { dxfUnit: "mm", originalUnit: null, unitAssessment: "unknown", layersAddedInDxf: null, layersAbsentFromDxf: null } });
    const newer = { ...opts, adapter: { ...opts.adapter, version: "Evidence adapter 1.1" } };
    await saveProfile(newer);
    const newApproval = prepareDwgConversion(dwg, newer).preview.approvalId;
    expect(await run("run", original, "--profile", profile, "--accept", newApproval, "--out", at("denied.json"))).toBe(1);
    expect(err.at(-1)).toContain("version did not match");
    expect(await io.readFileIfExists(at("denied.json"))).toBeNull();
  } finally { await rm(tmp, { recursive: true, force: true }); }
}, 60_000);

test("preview rejects files or adapter profiles without exact source and argument pins", () => {
  const opts = { schema: profileSchema, source: from, adapter: { name: "Test", executable: process.execPath, sha256: hash(dwg), version: "v1",
    versionArgs: ["--version"], files: [], args: ["--option=mode", "{input}", "{output}"] } };
  expect(() => prepareDwgConversion(Buffer.from(dxf), opts)).toThrow("recognizable header");
  expect(() => prepareDwgConversion(dwg, opts, { schema: "mutiny-dwg-source-inventory/v1", dwgSha256: hash(Buffer.from("different")), layers: [], units: null })).toThrow("this exact DWG");
  expect(() => prepareDwgConversion(dwg, { ...opts, adapter: { ...opts.adapter, executable: "PATH-helper" } })).toThrow("explicit absolute path");
  expect(() => prepareDwgConversion(dwg, { ...opts, adapter: { ...opts.adapter, args: ["{input}", "{inputDir}", "{output}"] } })).toThrow("one input");
  expect(prepareDwgConversion(dwg, opts).preview).toMatchObject({ inventory: null, adapter: { version: "v1" } });
});
