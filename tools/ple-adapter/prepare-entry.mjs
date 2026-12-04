// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEFAULT_REVISION = "957f9e38e860a5553ce3bd590bca7bcd33861236";
export const DEFAULT_MODEL = "google-cloud/gemini-4-neon";
const root = new URL("./", import.meta.url);
export const ENTRY_SOURCE_FILES = Object.freeze(["LICENSE", "NOTICE", "agent.mjs", "deliverable-readers.py", "diagnostics.mjs", "ifc-readback.py", "install.sh", "mutiny.mjs", "package.json", "package-lock.json", "protocol.mjs", "serve.mjs", "source-revisions.py", "workspace.mjs"]);

/** Prepare a new standalone entry directory. Never copy task files, traces, grading code or secrets. */
export async function prepareEntry({ output, mode, model = DEFAULT_MODEL, revision = DEFAULT_REVISION }) {
  if (!["mutiny", "baseline"].includes(mode)) throw new Error("Choose mutiny or baseline.");
  if (!/^google-cloud\/[a-z0-9][a-z0-9.-]{0,80}$/u.test(model)) throw new Error("Use an official google-cloud model id.");
  if (!/^[a-f0-9]{40}$/u.test(revision)) throw new Error("Pin a full public Mutiny commit SHA.");
  if (typeof output !== "string" || !output.trim()) throw new Error("Name a fresh output directory.");
  const out = resolve(output);
  await mkdir(out);
  for (const name of ENTRY_SOURCE_FILES) {
    const text = await readFile(fileURLToPath(new URL(name, root)), "utf8");
    await writeFile(resolve(out, name), text.replaceAll("\r\n", "\n"), { flag: "wx" });
  }
  await writeFile(resolve(out, ".gitattributes"), "* text=auto eol=lf\n", { flag: "wx" });
  const config = [
    `name: mutiny-ple-${mode}`, `model_api: ${model}`, `install: bash {src}/install.sh {src} ${revision}`, "serve: node {src}/serve.mjs", "env:",
    `  MUTINY_MODE: "${mode}"`, `  MUTINY_REVISION: "${revision}"`, '  MUTINY_REPO: "/opt/harness/mutiny"', "",
  ].join("\n");
  await writeFile(resolve(out, "submission.yaml"), config, { flag: "wx" });
  return out;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , output, mode, model, revision] = process.argv;
  if (!output || !mode || process.argv.length > 6) throw new Error("Usage: node tools/ple-adapter/prepare-entry.mjs <new-dir> <baseline|mutiny> [model] [public-mutiny-SHA]");
  process.stdout.write(`${await prepareEntry({ output, mode, model, revision })}\n`);
}
