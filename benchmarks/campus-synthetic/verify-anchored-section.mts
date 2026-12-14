// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { applyChangeset, buildViewScene, paperToModel, planCommit, sceneToSvg, sheetViewports, withUpgradePolicy, type Changeset } from "@permitzip/bim-kernel";
import { defineScript, checkScriptOutput, documents, runScript, sliceModel, units } from "@permitzip/bim-script";
import { nodeNoteFonts, renderDrawingSet } from "@permitzip/bim-sheets";
import { serverProtocol } from "@permitzip/bim-sync";
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from "pdf-lib";

// On-demand synthetic proof. This never updates the shared Showcase seed or issues a file.
const projectId = "synthetic-campus-output-matrix";
const studioPlan = "view-plan-l1";
const hallPlan = "view-plan-dh-l1";
const hallSection = "witness-hall-section";
const hallSheet = "witness-hall-sections";
const hallNumber = "A-153";
const studioNumber = "A-201";
const ftMm = 304.8;
const stamp = "2026-12-06T00:00:00Z";
const features = serverProtocol().features;
const elapsed = (start: number) => Number((performance.now() - start).toFixed(2));
const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const seedStart = performance.now();
const source = createShowcaseDemoModel(projectId);
const seedMs = elapsed(seedStart);
const sourceDigest = sha(JSON.stringify(source));
const start = { x: 108, y: 24 };
const end = { x: 238, y: 24 };
const asFeet = ({ x, y }: { x: number; y: number }) => ({ x: units.ft(x), y: units.ft(y) });

const script = defineScript({
  kind: "layout", reads: { levels: true, kinds: ["view", "sheet", "viewport", "organization"] }, parameters: {},
  notes: { publicNote: "Build a section and print page in this disposable synthetic witness only." },
  run(ctx) {
    documents.sectionView(ctx, { id: hallSection, name: "Data Hall section at DB", from: asFeet(start), to: asFeet(end),
      depth: units.ft(24), scale: 72, level: "L1", discipline: "architecture", referencingView: hallPlan,
      showInDisciplines: ["architecture"], headExt: units.ft(1), tailExt: units.ft(1),
      crop: { from: asFeet({ x: -7, y: -3 }), to: asFeet({ x: 145, y: 26 }) } });
    ctx.edit({ type: "set_view_properties", viewId: hallSection, props: { phaseId: "phase-2-data-center", phaseFilterId: "pf-complete" } });
    const sheet = documents.sheet(ctx, { id: hallSheet, number: hallNumber, name: "Data Hall sections", discipline: "architecture" });
    documents.place(ctx, sheet, hallSection, { x: units.mm(350), y: units.mm(300) });
  },
});
const scenarioStart = performance.now();
const result = await runScript(script, { slice: sliceModel(source, script.manifest.reads, [], features), scriptHash: "synthetic-campus-section", values: {} });
const checked = checkScriptOutput(source, result, { features, pictures: false });
assert.ok(checked.ok && result.kind === "edits", JSON.stringify(checked));
let scenario = source;
const history: Changeset[] = [];
const supported = new Set(features);
for (const [i, command] of result.batches.entries()) {
  const saved = withUpgradePolicy((feature) => supported.has(feature), () => planCommit(scenario, [], {
    actor: { id: "synthetic-fixture-reviewer", name: "Synthetic fixture reviewer", kind: "human" }, baseRevision: scenario.revision,
    idempotencyKey: `synthetic-campus-section-${i}`, command,
  }, () => stamp, history));
  if (!saved.ok) throw new Error(saved.error.message);
  history.push(saved.changeset);
  scenario = applyChangeset(scenario, saved.changeset);
}
const scenarioMs = elapsed(scenarioStart);
const additions = history.flatMap((cs) => cs.elements);
assert.deepEqual(additions.map((e) => e.kind).sort(), ["determination", "sheet", "view", "viewport"]);
assert.ok(additions.every((e) => !(e.id in source.elements)));
assert.equal(sha(JSON.stringify(source)), sourceDigest);
const snapshot = JSON.stringify(scenario);
const model = JSON.parse(snapshot) as typeof scenario;
const view = model.elements[hallSection];
assert.ok(view?.kind === "view" && view.props?.section);
assert.equal(view.props.section.referencingViewId, hallPlan);
const mm6 = (feet: number) => Number((feet * ftMm).toFixed(6));
assert.deepEqual(view.props.section.start, { x: mm6(start.x), y: mm6(start.y) });
assert.deepEqual(view.props.section.end, { x: mm6(end.x), y: mm6(end.y) });

const drawStarted = performance.now();
const hall = buildViewScene(model, hallSection);
const studio = buildViewScene(model, "view-sec-ew");
const svg = sceneToSvg(hall.scene);
const hallPlanSvg = sceneToSvg(buildViewScene(model, hallPlan).scene);
const studioPlanSvg = sceneToSvg(buildViewScene(model, studioPlan).scene);
assert.match(hallPlanSvg, />A-153<\//);
assert.doesNotMatch(studioPlanSvg, />A-153<\//);
for (const tag of ["D1", "D2", "D3", "D4", "D5", "D6"]) assert.match(svg, new RegExp(`>${tag}<\\/`));
assert.doesNotMatch(sceneToSvg(studio.scene), />D[1-6]<\//);

function cutBounds({ scene, frame }: ReturnType<typeof buildViewScene>) {
  return scene.primitives.flatMap((p) => {
    if (p.kind !== "fill") return [];
    const points = p.points.map((q) => paperToModel(frame, q));
    return [{ x0: Math.min(...points.map((q) => q.x)), y0: Math.min(...points.map((q) => q.y)),
      x1: Math.max(...points.map((q) => q.x)), y1: Math.max(...points.map((q) => q.y)) }];
  });
}
// Axis-aligned input geometry is enough for an independent calculation of the exact slab slice.
const slab = model.elements["slab-dh-l1"];
const studioSlab = model.elements["slab-l1-main"];
assert.ok(slab?.kind === "slab" && slab.placement?.kind === "area" && studioSlab?.kind === "slab" && studioSlab.placement?.kind === "area");
assert.equal(slab.placement.levelId, "L1");
assert.equal(studioSlab.placement.levelId, "L1");
const datum = model.elements.L1;
assert.ok(datum?.kind === "level");
const slabXs = slab.outline.map((p) => p.x);
const slabYs = slab.outline.map((p) => p.y);
assert.equal(new Set(slabXs).size, 2);
assert.equal(new Set(slabYs).size, 2);
assert.ok(Math.min(...slabYs) < start.y * ftMm && Math.max(...slabYs) > start.y * ftMm);
assert.ok(Math.max(...studioSlab.outline.map((p) => p.x)) < start.x * ftMm);
const expected = { x0: Math.min(...slabXs) - start.x * ftMm, x1: Math.max(...slabXs) - start.x * ftMm,
  y0: datum.elevationMm - slab.thickness, y1: datum.elevationMm };
const equalCut = (actual: typeof expected) => Math.abs(actual.x0 - expected.x0) < 0.1 && Math.abs(actual.x1 - expected.x1) < 0.1 &&
  Math.abs(actual.y0 - expected.y0) < 0.1 && Math.abs(actual.y1 - expected.y1) < 0.1;
assert.equal(cutBounds(hall).filter(equalCut).length, 1, "Expected one Hall slab cut at its exact projection and thickness");
assert.equal(cutBounds(studio).filter(equalCut).length, 0, "Studio must not show the Hall slab cut simply because both use L1");
const drawMs = elapsed(drawStarted);

// Independently reopen and decode page vector streams; the individual sheets are copied in the explicit request order.
function pageDigest(doc: PDFDocument, index: number) {
  const contents = doc.getPage(index).node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((entry) => doc.context.lookup(entry)) : [contents];
  assert.ok(streams.length > 0);
  const digest = createHash("sha256");
  for (const stream of streams) {
    assert.ok(stream instanceof PDFRawStream);
    const vector = decodePDFRawStream(stream).decode();
    assert.ok(vector.byteLength > 0);
    digest.update(vector);
  }
  return digest.digest("hex");
}
const printStart = performance.now();
const opts = { projectName: "Synthetic Campus", title: "Campus section package", renderer: "campus-section-witness",
  snapshotSha256: sha(snapshot), noteFonts: nodeNoteFonts(), sheets: [studioNumber, hallNumber] };
const set = await renderDrawingSet(model, opts);
assert.deepEqual(set.sheets.map(({ number, page }) => ({ number, page })), [{ number: studioNumber, page: 1 }, { number: hallNumber, page: 2 }]);
assert.deepEqual(set.sheets[1]?.views, [view.name]);
const studioSheet = model.elements["sheet-a201"];
assert.ok(studioSheet?.kind === "sheet");
const studioViews = sheetViewports(model, studioSheet).map(({ view: native }) => native);
assert.deepEqual(studioViews.map((native) => native.id).sort(), ["view-sec-ew", "view-sec-ns", "view-sec-partial-west"]);
assert.deepEqual(set.sheets[0]?.views, studioViews.map((native) => native.name));
const pdf = await PDFDocument.load(set.pdf.bytes);
assert.equal(pdf.getPageCount(), 2);
const pageDigests: string[] = [];
for (const [i, sheet] of set.sheetPdfs.entries()) {
  const file = await PDFDocument.load(sheet.bytes);
  const digest = pageDigest(file, 0);
  assert.equal(file.getPageCount(), 1);
  assert.equal(pageDigest(pdf, i), digest);
  pageDigests.push(digest);
}
assert.notEqual(pageDigests[0], pageDigests[1]);
await assert.rejects(() => renderDrawingSet(model, { ...opts, sheets: [studioNumber, "A-nonexistent"] }), /No sheet/);
const printMs = elapsed(printStart);
assert.equal(sha(JSON.stringify(source)), sourceDigest);
assert.equal(sha(JSON.stringify(model)), sha(snapshot));
export const sectionPackage = { kind: "synthetic-campus-section-package", source: { id: source.modelId, revision: source.revision, sha256: sourceDigest, seedMs },
  scenario: { revision: model.revision, scenarioMs, additions: additions.map((e) => e.id), snapshotSha256: sha(snapshot) },
  section: { id: hallSection, parentView: hallPlan, drawMs, expectedCutMm: expected, svgSha256: sha(svg) },
  drawingSet: { pages: set.sheets.map(({ number, page, views }) => ({ number, page, views })), byteLength: set.pdf.bytes.byteLength, sha256: sha(set.pdf.bytes), pageDigests, printMs },
  scope: "synthetic placed section and exact requested print pages only", sourceWritten: false };
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(sectionPackage, null, 2));
