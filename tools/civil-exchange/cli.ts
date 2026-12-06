// SPDX-License-Identifier: Apache-2.0
import { readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { z } from "zod";
import { artifactNames, civilExchangeReceipt, exchangeSelectionSchema, MAX_ARTIFACT_BYTES, type ExchangeArtifacts } from "./receipt";

const artifact = z.strictObject({ path: z.string().min(1), expectedDigest: z.string().optional() });
const manifestSchema = z.strictObject({
  artifacts: z.strictObject({
    sourceLandXml: artifact,
    nativeModel: artifact,
    returnedLandXml: artifact,
    cad: artifact,
    ifc: artifact,
  }),
  selection: exchangeSelectionSchema,
});

async function boundedRead(path: string, label: string, max: number): Promise<Buffer> {
  const info = await stat(path);
  if (!info.isFile() || info.size === 0 || info.size > max) throw new Error(`${label} is not a nonempty file within ${max} bytes.`);
  const bytes = await readFile(path);
  if (bytes.length === 0 || bytes.length > max) throw new Error(`${label} changed or exceeded its byte limit while reading.`);
  return bytes;
}

async function main(): Promise<void> {
  const [file, ...rest] = process.argv.slice(2);
  if (!file || rest.length > 0) throw new Error("Usage: node --import tsx tools/civil-exchange/cli.ts manifest.json");
  const path = resolve(file);
  const manifest = manifestSchema.parse(JSON.parse((await boundedRead(path, "Exchange manifest", 16 * 1024)).toString("utf8")));
  const artifacts = {} as Record<(typeof artifactNames)[number], ExchangeArtifacts[(typeof artifactNames)[number]]>;
  for (const name of artifactNames) {
    const entry = manifest.artifacts[name];
    artifacts[name] = { bytes: await boundedRead(resolve(dirname(path), entry.path), name, MAX_ARTIFACT_BYTES),
      ...(entry.expectedDigest !== undefined ? { expectedDigest: entry.expectedDigest } : {}) };
  }
  installFirstPartyAddOns();
  process.stdout.write(`${JSON.stringify(civilExchangeReceipt(artifacts, manifest.selection), null, 2)}\n`);
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
