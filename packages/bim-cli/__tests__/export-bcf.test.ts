/** @jest-environment node */
import { unzipSync } from "fflate";
import { readStep, rootedEntities } from "@permitzip/bim-ifc";
import { asRevision, executeCommand, payloadDigest, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { Model, RETURN, SUPPLY } from "../../bim-lint/__tests__/fixtures";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";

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

function disk(files: Record<string, Uint8Array>) {
  const store = new Map(Object.entries(files));
  return {
    store,
    async run(argv: readonly string[]) {
      let stdout = "", stderr = "";
      const io: MutinyIo = {
        repoRoot: "not-used",
        readFile: async (name) => { const bytes = store.get(name); if (!bytes) throw new Error(`no ${name}`); return bytes; },
        readFileIfExists: async (name) => store.get(name) ?? null,
        writeFile: async (name, bytes) => { store.set(name, bytes); },
        writeNewFile: async (name, bytes) => { if (store.has(name)) return false; store.set(name, bytes); return true; },
        stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; },
        now: () => "2026-12-08T09:30:00Z",
      };
      const code = await runMutiny(argv, io);
      return { code, stdout, stderr };
    },
  };
}

async function issued() {
  const model = clashModel();
  const files = disk({ "model.json": new TextEncoder().encode(modelFileText(model)) });
  expect(await files.run(["export", "ifc", "model.json", "--out", "Sample & West.ifc", "--name", "Sample Warehouse"])).toMatchObject({ code: 0 });
  const listed = await files.run(["export", "bcf", "model.json", "--ifc", "Sample & West.ifc", "--list", "--json"]);
  expect(listed).toMatchObject({ code: 0, stderr: "" });
  const finding = JSON.parse(listed.stdout).findings.find((f: { rule: string }) => f.rule === "clash-hard");
  if (!finding) throw new Error("expected the crossing ducts to clash");
  return { model, files, finding: finding.id as string };
}

const text = (zip: Record<string, Uint8Array>, name: string) => new TextDecoder().decode(zip[name]);
const xyz = (xml: string, tag: string) => {
  const hit = new RegExp(`<${tag}><X>([^<]+)</X><Y>([^<]+)</Y><Z>([^<]+)</Z></${tag}>`).exec(xml);
  if (!hit) throw new Error(`no ${tag}`);
  return [Number(hit[1]), Number(hit[2]), Number(hit[3])];
};

it("writes the camera saved on an orthographic 3D view into a BCF topic on the exact issued IFC", async () => {
  const { model, files, finding } = await issued();
  const ifc = files.store.get("Sample & West.ifc")!;
  const before = ifc.slice();
  const run = await files.run(["export", "bcf", "model.json", "--ifc", "Sample & West.ifc", "--finding", finding, "--view", "v-ortho", "--out", "review.bcfzip", "--json"]);
  expect(run).toMatchObject({ code: 0, stderr: "" });
  const receipt = JSON.parse(run.stdout);
  expect(receipt).toMatchObject({ status: "written", ifcSha256: payloadDigest(ifc), camera: { viewId: "v-ortho" } });

  const zip = unzipSync(files.store.get("review.bcfzip")!);
  expect(Object.keys(zip)).toEqual(["bcf.version", `${receipt.topicId}/`, `${receipt.topicId}/markup.bcf`, `${receipt.topicId}/viewpoint.bcfv`]);
  expect(text(zip, "bcf.version")).toContain('VersionId="2.1"');
  const markup = text(zip, `${receipt.topicId}/markup.bcf`);
  expect(markup).toContain("<Filename>Sample &amp; West.ifc</Filename>");
  expect(markup).toContain(payloadDigest(ifc));
  expect(markup).toContain(`revision ${model.revision}`);
  expect(markup).toContain(`<Viewpoints Guid="${receipt.viewpointId}">`);

  // The components are the finding's elements, each one object in the actual file.
  const view = text(zip, `${receipt.topicId}/viewpoint.bcfv`);
  const guids = [...view.matchAll(/IfcGuid="([^"]+)"/g)].map((hit) => hit[1]);
  expect(guids).toEqual(receipt.components);
  expect(guids).toHaveLength(2);
  const roots = rootedEntities(readStep(new TextDecoder().decode(ifc)));
  for (const guid of guids) expect(roots.filter((root) => root.globalId === guid)).toHaveLength(1);
  const project = roots.find((root) => root.type === "IFCPROJECT")!;
  expect(markup).toContain(`IfcProject="${project.globalId}"`);

  // The saved camera, in the IFC's axes and metres: eye at the eye, looking at the target, up square to it.
  expect(view).toContain("<OrthogonalCamera>");
  expect(view).not.toMatch(/PerspectiveCamera|Snapshot|ClippingPlane|Lines/);
  expect(xyz(view, "CameraViewPoint")).toEqual([9.144, -10, 8]);
  const look = [TARGET.x - EYE.x, TARGET.y - EYE.y, TARGET.z - EYE.z];
  const length = Math.hypot(...look);
  const direction = xyz(view, "CameraDirection");
  direction.forEach((value, i) => expect(value).toBeCloseTo(look[i]! / length, 8));
  const up = xyz(view, "CameraUpVector");
  expect(Math.hypot(...up)).toBeCloseTo(1, 8);
  expect(up[0]! * direction[0]! + up[1]! * direction[1]! + up[2]! * direction[2]!).toBeCloseTo(0, 8);
  expect(up[2]).toBeGreaterThan(0);
  expect(view).toContain("<ViewToWorldScale>12</ViewToWorldScale>");

  // Neither input changed, and the same request gives the same bytes.
  expect(files.store.get("Sample & West.ifc")).toEqual(before);
  const again = await files.run(["export", "bcf", "model.json", "--ifc", "Sample & West.ifc", "--finding", finding, "--view", "v-ortho", "--out", "again.bcfzip"]);
  expect(again.code).toBe(0);
  expect(files.store.get("again.bcfzip")).toEqual(files.store.get("review.bcfzip"));

  // Without a view: the same topic, selection only, a different viewpoint.
  const plain = JSON.parse((await files.run(["export", "bcf", "model.json", "--ifc", "Sample & West.ifc", "--finding", finding, "--out", "plain.bcfzip", "--json"])).stdout);
  expect(plain.topicId).toBe(receipt.topicId);
  expect(plain.viewpointId).not.toBe(receipt.viewpointId);
  expect(text(unzipSync(files.store.get("plain.bcfzip")!), `${plain.topicId}/viewpoint.bcfv`)).not.toContain("Camera");
});

it("refuses an IFC this model didn't write, a perspective or missing view, and an existing output", async () => {
  const { files, finding } = await issued();
  const ifc = files.store.get("Sample & West.ifc")!;
  const changed = ifc.slice();
  changed[changed.length - 30] = changed[changed.length - 30] === 0x31 ? 0x32 : 0x31;
  files.store.set("changed.ifc", changed);
  const bcf = (ifcName: string, ...rest: string[]) => files.run(["export", "bcf", "model.json", "--ifc", ifcName, ...rest]);
  expect(await bcf("changed.ifc", "--list")).toMatchObject({ code: 1, stderr: expect.stringContaining("isn't the one this model writes") });
  expect(await bcf("Sample & West.ifc", "--finding", finding, "--view", "v-persp", "--out", "p.bcfzip"))
    .toMatchObject({ code: 1, stderr: expect.stringContaining("perspective view") });
  expect(await bcf("Sample & West.ifc", "--finding", finding, "--view", "no-such-view", "--out", "n.bcfzip"))
    .toMatchObject({ code: 1, stderr: expect.stringContaining("isn't a saved 3D view") });
  expect(await bcf("Sample & West.ifc", "--finding", "not-a-finding", "--out", "f.bcfzip"))
    .toMatchObject({ code: 1, stderr: expect.stringContaining("--list") });
  files.store.set("taken.bcfzip", new Uint8Array([1]));
  expect(await bcf("Sample & West.ifc", "--finding", finding, "--out", "taken.bcfzip")).toMatchObject({ code: 1, stderr: expect.stringContaining("already there") });
  expect(files.store.get("taken.bcfzip")).toEqual(new Uint8Array([1]));
  expect(await bcf("Sample & West.ifc", "--finding", finding, "--out", "review.zip")).toMatchObject({ code: 2 });
  for (const name of ["p.bcfzip", "n.bcfzip", "f.bcfzip"]) expect(files.store.has(name)).toBe(false);
});
