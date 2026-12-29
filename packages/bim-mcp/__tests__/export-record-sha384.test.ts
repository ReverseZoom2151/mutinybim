/**
 * @jest-environment node
 *
 * #3581: an exported file's record names a sha384 digest. For one release it
 * also keeps the sha256 field older readers use; readers take either, and
 * refuse an algorithm they don't know.
 *
 * Fails on main: exported files carried only `sha256`.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { exportRecordDigestProblem } from "@permitzip/bim-kernel/formats";
import type { ScriptExportRequest } from "@permitzip/bim-script";
import { exampleExportedFiles } from "../src/examples";
import { localScriptFileExporter } from "../src/local/export-files";
import { exportedFileFields } from "../src/scripts/deferred-export";

it("writes a sha384 digest beside the transition sha256, both of the saved bytes", async () => {
  const model = createShowcaseDemoModel("showcase-export-sha384-3581");
  const wall = Object.values(model.elements).find((e) => e.kind === "wall");
  if (!wall) throw new Error("the Showcase has walls");
  const request: ScriptExportRequest = { target: "stl", scope: { kind: "elements", ids: [wall.id] }, label: "one wall", fileName: "wall.stl" };
  const outDir = await mkdtemp(path.join(tmpdir(), "mutinybim-export-sha384-"));
  try {
    const [file] = await localScriptFileExporter(outDir)(null, { project_id: "local", model_id: model.modelId }, model, [request]);
    if (!file?.filePath) throw new Error("the local exporter saves the file");
    const bytes = await readFile(file.filePath);
    expect(file.digest).toBe(`sha384:${createHash("sha384").update(bytes).digest("hex")}`);
    expect(file.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    // New files are named by the sha384 digest.
    expect(path.basename(file.filePath)).toContain(`-${file.digest.slice(7, 15)}-wall.stl`);

    // The answer an agent reads names both, and a reader checks both against the bytes.
    const answered = (exportedFileFields([file]).exported_files as Record<string, unknown>[])[0];
    expect(answered).toMatchObject({ digest: file.digest, sha256: file.sha256 });
    expect(exportRecordDigestProblem(answered, bytes)).toBeNull();
    expect(exampleExportedFiles.parse([answered])[0]?.digest).toBe(file.digest);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}, 120_000);

describe("reading exported_files from a tool answer", () => {
  const file = { label: "model", target: "ifc", file_name: "model.ifc", mime: "application/x-step", size_bytes: 4 };
  const sha256 = "a".repeat(64);

  it("takes an older server's sha256-only answer", () => {
    expect(exampleExportedFiles.parse([{ ...file, sha256 }])[0]?.digest).toBe(`sha256:${sha256}`);
  });

  it("refuses an unknown algorithm, a damaged digest and a file with no digest", () => {
    expect(() => exampleExportedFiles.parse([{ ...file, digest: `md5:${"a".repeat(32)}` }])).toThrow(/names a md5 digest/);
    expect(() => exampleExportedFiles.parse([{ ...file, digest: "sha384:short" }])).toThrow(/damaged digest/);
    expect(() => exampleExportedFiles.parse([file])).toThrow(/model.ifc.*has no digest/);
  });
});
