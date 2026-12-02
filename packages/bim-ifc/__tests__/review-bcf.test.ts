/** @jest-environment node */
import { unzipSync } from "fflate";
import { payloadDigest } from "@permitzip/bim-kernel";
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
