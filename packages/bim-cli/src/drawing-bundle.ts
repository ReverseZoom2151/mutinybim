// SPDX-License-Identifier: Apache-2.0
import { dirname, resolve } from "node:path";
import { inspectDrawingBundle, parseDrawingBundleManifest, pinDrawingBundle, type DrawingBundleInput } from "@permitzip/bim-kernel";
import type { MutinyIo } from "./cli";
import { openDrawingBundleStore, readDrawingBundleMember } from "./drawing-bundle-store";

export const DRAWING_BUNDLE_USAGE = `mutiny cad bundle
  cad bundle pin <folder-relative-manifest.json> --store <local-store> [--json]
  cad bundle inspect <sha256:...> --store <local-store> [--json]
`;

export async function runDrawingBundle(args: readonly string[], io: MutinyIo): Promise<number> {
  const [action, source, ...flags] = args;
  if (!action || ["help", "--help", "-h"].includes(action)) { io.stdout(DRAWING_BUNDLE_USAGE); return 0; }
  if (!["pin", "inspect"].includes(action) || !source || source.startsWith("--")) throw new Error(DRAWING_BUNDLE_USAGE);
  let local: string | undefined, json = false;
  for (let i = 0; i < flags.length; i++) {
    const arg = flags[i];
    if (arg === "--json" && !json) json = true;
    else if (arg === "--store" && !local && flags[i + 1] && !flags[i + 1]!.startsWith("--")) local = flags[++i];
    else throw new Error(DRAWING_BUNDLE_USAGE);
  }
  if (!local) throw new Error(DRAWING_BUNDLE_USAGE);
  const store = openDrawingBundleStore(local);
  if (action === "pin") {
    const file = resolve(source);
    const manifest = parseDrawingBundleManifest(JSON.parse(Buffer.from(await io.readFile(file)).toString("utf8")));
    let total = 0;
    const files: DrawingBundleInput["files"][number][] = [];
    for (const slot of manifest.files) {
      const original = await readDrawingBundleMember(dirname(file), slot.path);
      if ((total += original.length) > 64 * 1024 * 1024) throw new Error("The selected package exceeds the drawing bundle byte limit.");
      files.push({ ...slot, original });
    }
    const receipt = await pinDrawingBundle({ ...manifest, files }, store);
    io.stdout(json ? JSON.stringify(receipt, null, 2) : `Pinned ${receipt.slots.length} file slots at ${receipt.digest}. Inspect the receipt before treating the CAD as complete.`);
  } else {
    const coverage = await inspectDrawingBundle(source, store);
    const text = [
      `Drawing dependency report for ${coverage.receipt}. CAD coverage: ${coverage.cadCoverage}.`,
      ...coverage.dependencies.map((d) => `  ${d.from}: ${d.declaration.kind} ${(d.expectedSlot ?? d.declaration.path) || "(missing declared path)"} — ${d.state}`),
      ...coverage.uninspectableDrawings.map((path) => `  Unable to inspect: ${path}`),
      ...coverage.fallbackPdfs.map((slot) => `  Separate fallback: ${slot.path}`),
    ];
    io.stdout(json ? JSON.stringify(coverage, null, 2) : text.join("\n"));
  }
  return 0;
}
