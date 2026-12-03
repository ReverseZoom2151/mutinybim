/** @jest-environment node */
import { unzipSync } from "fflate";
import { payloadDigest } from "@permitzip/bim-kernel";
import { qty } from "@permitzip/bim-units";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { Model, RETURN, SUPPLY } from "../../bim-lint/__tests__/fixtures";
import { exportIfc, readStep, rootedEntities } from "../src";
import { pairReviewIfc } from "../src/review-bcf";

function fixture() {
  const native = new Model();
  native.duct("sa", SUPPLY, [[10, 10], [50, 10]], 9);
  native.duct("ra", RETURN, [[30, 0], [30, 30]], 9);
  const model = native.head;
  const input = {
    model, project: { id: "sample-review", name: "Sample Warehouse" },
    fileName: "Sample & West.ifc", timeStamp: "2026-12-01T10:00:00Z",
  };
  const lint = new LintEngine();
  lint.build(model);
  const finding = lint.check({ config: DEFAULT_LINT_CONFIG }).find((item) => item.rule === "clash-hard");
  if (!finding) throw new Error("expected a detected clash");
  const file = exportIfc(input);
  return { input, file, finding };
}

test("writes one stable BCF 2.1 topic with only the exact companion IFC's components", () => {
  const { input, file, finding } = fixture();
  const before = file.bytes.slice();
  const modelBefore = JSON.stringify(input.model);
  const paired = pairReviewIfc(input, file.bytes, input.fileName);
  const archive = paired.selectionOnlyZip(finding);
  expect(paired.selectionOnlyZip(finding).bytes).toEqual(archive.bytes);
  expect(archive.digest).toBe(payloadDigest(before));
  expect(archive.revision).toBe(input.model.revision);
  const zip = unzipSync(archive.bytes);
  const entries = Object.keys(zip);
  expect(entries).toEqual(["bcf.version", `${archive.topicId}/`, `${archive.topicId}/markup.bcf`, `${archive.topicId}/viewpoint.bcfv`]);
  const text = (name: string) => new TextDecoder().decode(zip[name]);
  expect(text("bcf.version")).toContain('VersionId="2.1"');
  const markup = text(`${archive.topicId}/markup.bcf`);
  expect(markup).toContain(`<Topic Guid="${archive.topicId}"`);
  expect(markup).toContain("Sample &amp; West.ifc");
  expect(markup).toContain(archive.digest);
  expect(markup).toContain(`revision ${input.model.revision}`);
  const selection = text(`${archive.topicId}/viewpoint.bcfv`);
  expect(selection).not.toMatch(/Camera|Snapshot|ClippingPlane/);
  const ids = [...selection.matchAll(/IfcGuid="([^"]+)"/g)].map((hit) => hit[1]);
  expect(ids).toEqual(archive.componentGlobalIds);
  expect(ids).toHaveLength(2);
  const roots = rootedEntities(readStep(file.text));
  for (const id of ids) expect(roots.filter((root) => root.globalId === id)).toHaveLength(1);
  expect(archive.componentGlobalIds).toEqual([...finding.elementIds].sort().map((id) => file.report.globalIds[id]));
  expect(file.bytes).toEqual(before);
  expect(JSON.stringify(input.model)).toBe(modelBefore);
});

test("refuses a changed or differently stamped IFC and withholds linked or missing component targets", () => {
  const { input, file, finding } = fixture();
  const changed = file.bytes.slice();
  changed[0] = 0;
  expect(() => pairReviewIfc(input, changed, input.fileName)).toThrow(/byte for byte/);
  expect(() => pairReviewIfc({ ...input, timeStamp: "2026-12-01T10:02:00Z" }, file.bytes, input.fileName)).toThrow(/byte for byte/);
  expect(() => pairReviewIfc(input, file.bytes, "../issued.ifc")).toThrow(/without a directory/);
  const paired = pairReviewIfc(input, file.bytes, input.fileName);
  expect(() => paired.selectionOnlyZip({ ...finding, elementIds: ["not-in-ifc"] })).toThrow(/matching object/);
  expect(() => paired.selectionOnlyZip({ ...finding, linked: [{ globalId: "foreign" }] })).toThrow(/linked objects/);
});

test("uses a supplied orthogonal camera for the exact IFC in BCF metres and gives changed views new ids", () => {
  const { input, file, finding } = fixture();
  const paired = pairReviewIfc(input, file.bytes, input.fileName);
  const plain = paired.selectionOnlyZip(finding);
  const camera = {
    ifcDigest: plain.digest,
    point: [qty("length", 1000, "mm"), qty("length", -2, "m"), qty("length", 6500, "mm")],
    direction: [0, 0, -2],
    up: [0, 3, 0],
    viewToWorldScale: qty("length", 5000, "mm"),
  } as const;
  const archive = paired.orthogonalViewZip(finding, camera);
  expect(paired.orthogonalViewZip(finding, camera).bytes).toEqual(archive.bytes);
  expect(archive.topicId).toBe(plain.topicId);
  expect(archive.componentGlobalIds).toEqual(plain.componentGlobalIds);
  const text = (value: Uint8Array, name: string) => new TextDecoder().decode(unzipSync(value)[`${archive.topicId}/${name}`]);
  const view = text(archive.bytes, "viewpoint.bcfv");
  expect(view).toContain("<OrthogonalCamera>");
  expect(view).toContain("<CameraViewPoint><X>1</X><Y>-2</Y><Z>6.5</Z></CameraViewPoint>");
  expect(view).toContain("<CameraDirection><X>0</X><Y>0</Y><Z>-1</Z></CameraDirection>");
  expect(view).toContain("<CameraUpVector><X>0</X><Y>1</Y><Z>0</Z></CameraUpVector>");
  expect(view).toContain("<ViewToWorldScale>5</ViewToWorldScale>");
  expect(view).not.toMatch(/PerspectiveCamera|Snapshot|ClippingPlane/);

  const changed = paired.orthogonalViewZip(finding, { ...camera, viewToWorldScale: qty("length", 6000, "mm") });
  const viewId = (bytes: Uint8Array) => text(bytes, "markup.bcf").match(/<Viewpoints Guid="([^"]+)"/)?.[1];
  expect(viewId(archive.bytes)).toBeTruthy();
  expect(viewId(archive.bytes)).not.toBe(viewId(changed.bytes));
  expect(viewId(archive.bytes)).not.toBe(viewId(plain.bytes));
  expect(paired.selectionOnlyZip(finding).bytes).toEqual(plain.bytes);

  expect(() => paired.orthogonalViewZip(finding, { ...camera, ifcDigest: "other-companion" })).toThrow(/exact companion/);
  expect(() => paired.orthogonalViewZip(finding, { ...camera, direction: [0, 0, 0] })).toThrow(/non-zero/);
  expect(() => paired.orthogonalViewZip(finding, { ...camera, up: [0, 0, 1] })).toThrow(/perpendicular/);
  expect(() => paired.orthogonalViewZip(finding, { ...camera, viewToWorldScale: qty("length", 0, "m") })).toThrow(/positive/);
});
