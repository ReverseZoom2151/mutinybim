/** @jest-environment node */
// Backlog H03: a script queues one coordination finding as a BCF topic on the IFC exported in the same run.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { unzipSync } from "fflate";
import { readStep, rootedEntities } from "@permitzip/bim-ifc";
import { asRevision, executeCommand, payloadDigest, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { checks, defineScript, documents, runScript, sliceModel, type ExportBcfResult } from "@permitzip/bim-script";
import { captureBcf } from "../../bim-editor/src/editor/ifc-export/capture-bcf";
import { Model, RETURN, SUPPLY } from "../../bim-lint/__tests__/fixtures";
import { exportScriptRequests } from "../src/scripts/export-files";
import { localScriptFileExporter } from "../src/local/export-files";

const EYE = { x: 9144, y: -10000, z: 8000 };
const TARGET = { x: 9144, y: 1000, z: 0 };

/** Two crossing ducts (a hard clash) and two saved 3D views of them: one orthographic, one perspective. */
function clashModel(): ModelState {
  const native = new Model();
  native.duct("sa", SUPPLY, [[10, 10], [50, 10]], 9);
  native.duct("ra", RETURN, [[30, 0], [30, 30]], 9);
  const commands: Command[] = [
    { type: "create_3d_view", viewId: "v-ortho", name: "Clash, orthographic", projection: "orthographic",
      camera: { eye: EYE, target: TARGET, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 12_000 } },
    { type: "create_3d_view", viewId: "v-persp", name: "Clash, perspective",
      camera: { eye: EYE, target: TARGET, up: { x: 0, y: 0, z: 1 }, fovDeg: 50, orthoHeightMm: 12_000 } },
  ];
  return commands.reduce<ModelState>((current, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(current, command));
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: asRevision(current.revision + 1) };
  }, { ...native.head, modelId: "bcf-sample" });
}

const bcfScript = (spec: { view?: string; ifcFileName?: string; finding?: string }) => defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const finding = spec.finding ?? checks.clashes(ctx).find((f) => f.rule === "clash-hard")?.id;
    if (!finding) throw new Error("expected the crossing ducts to clash");
    ctx.report("BCF", documents.exportBcf(ctx, { finding, ...(spec.view ? { view: spec.view } : {}), ...(spec.ifcFileName ? { ifcFileName: spec.ifcFileName } : {}) }));
  },
});

const run = (model: ModelState, spec: Parameters<typeof bcfScript>[0]) => {
  const script = bcfScript(spec);
  return runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:bcf" });
};

const text = (zip: Record<string, Uint8Array>, name: string) => new TextDecoder().decode(zip[name]);
const xyz = (xml: string, tag: string) => {
  const hit = new RegExp(`<${tag}><X>([^<]+)</X><Y>([^<]+)</Y><Z>([^<]+)</Z></${tag}>`).exec(xml);
  if (!hit) throw new Error(`no ${tag}`);
  return [Number(hit[1]), Number(hit[2]), Number(hit[3])];
};

it("documents.exportBcf queues the IFC and a BCF whose topic points into exactly that file, from the saved camera", async () => {
  const model = clashModel();
  const output = await run(model, { view: "v-ortho", ifcFileName: "Sample-West.ifc" });
  if (output.kind !== "edits") throw new Error("expected a run");
  expect(output.steps).toBe(0);
  expect(output.exports?.map((r) => [r.target, r.fileName])).toEqual([["ifc", "Sample-West.ifc"], ["bcf", "Sample-West.bcfzip"]]);
  const queued = output.report?.[0]?.value as ExportBcfResult;
  expect(queued).toMatchObject({ rule: "clash-hard", elementIds: ["ra-s1", "sa-s1"], camera: { viewId: "v-ortho", viewToWorldScale: 12 } });

  const files = await exportScriptRequests(model, output.exports!, { project: { id: "bcf-sample", name: "Sample Warehouse" }, timeStamp: "2026-12-08T09:30:00Z" });
  expect(files.map((f) => [f.target, f.fileName, f.mime])).toEqual([["ifc", "Sample-West.ifc", "application/x-step"], ["bcf", "Sample-West.bcfzip", "application/zip"]]);
  expect(files[1]!.metadata?.counts).toEqual({ topics: 1, components: 2 });

  // Re-export to get the bytes the host wrote (same model, project and time: same bytes).
  const bytes: Uint8Array[] = [];
  await exportScriptRequests(model, output.exports!, { project: { id: "bcf-sample", name: "Sample Warehouse" }, timeStamp: "2026-12-08T09:30:00Z", persist: async (a) => { bytes.push(a.bytes); } });
  const [ifc, bcfZip] = bytes as [Uint8Array, Uint8Array];
  const receipt = files[1]!.metadata?.bcf_receipt;
  const capture = (change = {}, file = ifc, view = "v-ortho", authorized = true) =>
    captureBcf(model, authorized, JSON.stringify({ ...(receipt as object), ...change }), "Sample-West.ifc", file, view);
  // The actual editor download must reopen to the same IDs and camera as the original topic below.
  const reopened = capture();
  expect(Buffer.from(reopened.bytes).equals(Buffer.from(bcfZip))).toBe(true);
  expect(() => capture({}, ifc, "v-ortho", false)).toThrow(/permission/);
  expect(() => capture({ revision: -1 })).toThrow(/revision/);
  expect(() => capture({ snapshotDigest: "changed" })).toThrow(/revision/);
  expect(() => capture({}, ifc.slice(1))).toThrow(/exact IFC/);
  expect(() => capture({ ifcDigest: payloadDigest(ifc.slice(1)) }, ifc.slice(1))).toThrow(/isn't the one/);
  expect(() => capture({}, ifc, "v-persp")).toThrow(/perspective/);
  expect(() => capture({ findingId: "unknown" })).toThrow(/finding/);
  expect(files[0]!.sha256).toBe(payloadDigest(ifc).replace(/^sha256:/, ""));
  expect(files[1]!.metadata?.summary).toContain(payloadDigest(ifc));

  const zip = unzipSync(bcfZip);
  const topic = Object.keys(zip).find((name) => name.endsWith("/markup.bcf"))!.split("/")[0]!;
  expect(text(zip, "bcf.version")).toContain('VersionId="2.1"');
  const markup = text(zip, `${topic}/markup.bcf`);
  expect(markup).toContain("<Filename>Sample-West.ifc</Filename>");
  expect(markup).toContain(payloadDigest(ifc));
  const roots = rootedEntities(readStep(new TextDecoder().decode(ifc)));
  expect(markup).toContain(`IfcProject="${roots.find((root) => root.type === "IFCPROJECT")!.globalId}"`);

  const view = text(zip, `${topic}/viewpoint.bcfv`);
  const guids = [...view.matchAll(/IfcGuid="([^"]+)"/g)].map((hit) => hit[1]);
  expect(guids).toHaveLength(2);
  for (const guid of guids) expect(roots.filter((root) => root.globalId === guid)).toHaveLength(1);
  expect(xyz(view, "CameraViewPoint")).toEqual([9.144, -10, 8]);
  const look = [TARGET.x - EYE.x, TARGET.y - EYE.y, TARGET.z - EYE.z];
  const length = Math.hypot(...look);
  xyz(view, "CameraDirection").forEach((value, i) => expect(value).toBeCloseTo(look[i]! / length, 8));
  expect(view).toContain("<ViewToWorldScale>12</ViewToWorldScale>");
  expect(view).not.toMatch(/PerspectiveCamera|Snapshot|ClippingPlane/);

  // Without a view: the same topic, selection only.
  const plain = await run(model, {});
  if (plain.kind !== "edits") throw new Error("expected a run");
  expect(plain.exports?.map((r) => r.fileName)).toEqual(["bcf-sample.ifc", "bcf-sample.bcfzip"]);
  const plainBytes: Uint8Array[] = [];
  await exportScriptRequests(model, plain.exports!, { timeStamp: "2026-12-08T09:30:00Z", persist: async (a) => { plainBytes.push(a.bytes); } });
  const plainZip = unzipSync(plainBytes[1]!);
  expect(Object.keys(plainZip)).toContain(`${topic}/viewpoint.bcfv`);
  expect(text(plainZip, `${topic}/viewpoint.bcfv`)).not.toContain("Camera");
});

it("refuses a perspective or missing view, an unknown finding and an unsafe IFC name, and queues nothing", async () => {
  const model = clashModel();
  await expect(run(model, { view: "v-persp" })).rejects.toThrow(/perspective view/);
  await expect(run(model, { view: "no-such-view" })).rejects.toThrow(/isn't a saved 3D view/);
  await expect(run(model, { finding: "not-a-finding" })).rejects.toThrow(/checks\.clashes/);
  await expect(run(model, { ifcFileName: "Sample & West.ifc" })).rejects.toThrow(/letters, digits/);
});

it("refuses an isolated or ambiguous BCF request before writing either file", async () => {
  const model = clashModel();
  const output = await run(model, {});
  if (output.kind !== "edits") throw new Error("expected a run");
  const [companion, bcf] = output.exports!;
  const persist = jest.fn();
  await expect(exportScriptRequests(model, [bcf!], { persist })).rejects.toThrow(/exactly one matching model IFC/);
  await expect(exportScriptRequests(model, [companion!, { ...companion! }, bcf!], { persist })).rejects.toThrow(/exactly one matching model IFC/);
  const sameLocalName = { ...companion!, fileName: "BCF-SAMPLE.IFC" };
  await expect(exportScriptRequests(model, [companion!, sameLocalName, bcf!], { persist })).rejects.toThrow(/different file name/);
  const staleCamera = { ...bcf!, bcf: { ...bcf!.bcf!, camera: {
    viewId: "v-ortho", point: [1, 2, 3] as const, direction: [1, 0, 0] as const, up: [0, 0, 1] as const, viewToWorldScale: 12,
  } } };
  await expect(exportScriptRequests(model, [companion!, staleCamera], { persist })).rejects.toThrow(/camera changed/);
  const missingObject = { ...bcf!, bcf: { ...bcf!.bcf!, finding: { ...bcf!.bcf!.finding, elementIds: ["not-in-ifc"] } } };
  await expect(exportScriptRequests(model, [companion!, missingObject], { persist })).rejects.toThrow(/no single matching object/);
  expect(persist).not.toHaveBeenCalled();
});

it("keeps local companions together under the IFC basename in the BCF header", async () => {
  const model = clashModel();
  const output = await run(model, {});
  if (output.kind !== "edits") throw new Error("expected a run");
  const dir = await mkdtemp(join(tmpdir(), "mutiny-bcf-test-"));
  try {
    const exported = await localScriptFileExporter(dir)({}, { project_id: "bcf-sample", model_id: "bcf-sample" }, model, output.exports!);
    const [ifc, bcf] = exported;
    expect(dirname(ifc!.filePath!)).toBe(dirname(bcf!.filePath!));
    expect(basename(ifc!.filePath!)).toBe("bcf-sample.ifc");
    expect(basename(bcf!.filePath!)).toBe("bcf-sample.bcfzip");
    const zip = unzipSync(await readFile(bcf!.filePath!));
    const markup = Object.keys(zip).find((name) => name.endsWith("/markup.bcf"))!;
    expect(text(zip, markup)).toContain("<Filename>bcf-sample.ifc</Filename>");
    expect(text(zip, markup)).toContain(payloadDigest(await readFile(ifc!.filePath!)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
