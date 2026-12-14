// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { defineScript, documents, runScript, sliceModel } from "@permitzip/bim-script";
import { scriptExportManifest, describeScriptExports } from "../src/scripts/deferred-export";
import { localScriptFileExporter } from "../src/local/export-files";

it("keeps the approved IFC4 profile through the actual file write and refuses a strict mixed model", async () => {
  const model = createShowcaseDemoModel("ifc4-profile");
  const args = { project_id: "local", model_id: model.modelId };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      documents.exportModel(ctx, { format: "ifc", schema: "IFC4", fileName: "strict.ifc" });
      documents.exportModel(ctx, { format: "ifc", schema: "IFC4", ifc4Profile: "compatible", fileName: "mixed.ifc" });
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "ifc4-profile" });
  if (result.kind !== "edits" || !result.exports) throw new Error("Missing export requests");
  const files = result.exports;
  expect(scriptExportManifest(args, "edits", model.revision, files).files.map(f => f.options)).toEqual([
    { schema: "IFC4", ifc4_profile: "architecture" },
    { schema: "IFC4", ifc4_profile: "compatible" },
  ]);
  expect(describeScriptExports(files)[1]).toContain("compatible");
  const dir = await mkdtemp(path.join(tmpdir(), "ifc4-profiles-"));
  try {
    const write = localScriptFileExporter(dir);
    await expect(write(null, args, model, [files[1]!, files[0]!])).rejects.toThrow(/architecture export stopped/);
    expect((await readdir(dir, { recursive: true })).filter(f => f.endsWith(".ifc"))).toEqual([]);
    const [saved] = await write(null, args, model, [files[1]!]);
    expect(await readFile(saved!.filePath!, "utf8")).toContain("FILE_SCHEMA(('IFC4'))");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 90000);
