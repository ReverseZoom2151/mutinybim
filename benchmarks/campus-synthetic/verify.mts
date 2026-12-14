// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asElementId, buildViewScene, runNeighbours, sceneToSvg } from "@permitzip/bim-kernel";
import { ExportTargetError, exportTo } from "@permitzip/bim-kernel/formats";
import { nodeNoteFonts, renderDrawingSet } from "@permitzip/bim-sheets";
import { danglingReferences, entityCounts, exportIfc, readStep, rootedEntities } from "@permitzip/bim-ifc";
import { extractThermalEnvelopeAndAssumptions } from "@permitzip/bim-pack-thermal";
import { PDFDocument } from "pdf-lib";

// Read/measure only. This deliberately does not hook an issue, publish a PDF, or filter a model in place.
const project = { id: "synthetic-campus-output-matrix", name: "Synthetic Campus" };
const timeStamp = "2026-12-06T00:00:00Z";
const millis = (since: number) => Number((performance.now() - since).toFixed(2));
const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const since = performance.now();
const model = createShowcaseDemoModel(project.id);
const seedMs = millis(since);
const before = sha(JSON.stringify(model));
const base = { model, project, timeStamp };

interface Case {
  readonly building: string;
  readonly slab: string;
  readonly route: string;
  readonly system: string;
  readonly spaces: readonly string[];
  readonly routeEntity: string;
  readonly segments: number;
  readonly plan: string;
  readonly positive: RegExp;
  readonly negative: RegExp;
  readonly sheet: string;
  readonly x: readonly [number, number];
}
const cases: readonly Case[] = [
  { building: "studio", slab: "slab-l1-main", route: "sa-main-s3", system: "sys-sa", spaces: ["sp-102", "sp-104"], routeEntity: "IFCDUCTSEGMENT", segments: 13, plan: "view-plan-l1",
    positive: />RESTROOM<\//, negative: /DATA HALL (01|02)/, sheet: "A-101", x: [-2, 20] },
  { building: "data-hall", slab: "slab-dh-l1", route: "show-hall-tray-s1", system: "show-hall-tray", spaces: ["sp-214", "sp-217"], routeEntity: "IFCCABLECARRIERSEGMENT", segments: 2, plan: "view-plan-dh-l1",
    positive: /DATA HALL 01 \(WEST POD\)/, negative: />RESTROOM<\//, sheet: "S-151", x: [30, 75] },
];

// Re-read the emitted GLB binary, not just its manifest. Each POSITION accessor is VEC3 f32.
function reopenGlb(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(data.getUint32(0, true), 0x46546c67);
  assert.equal(data.getUint32(4, true), 2);
  assert.equal(data.getUint32(8, true), bytes.byteLength);
  const jsonBytes = data.getUint32(12, true);
  assert.equal(data.getUint32(16, true), 0x4e4f534a);
  const jsonEnd = 20 + jsonBytes;
  const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(20, jsonEnd))) as {
    nodes: { mesh: number; extras: { mutinybimId: string } }[];
    meshes: { primitives: { attributes: { POSITION: number } }[] }[];
    accessors: { bufferView: number; byteOffset?: number; count: number; componentType: number; type: string }[];
    bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
  };
  assert.equal(data.getUint32(jsonEnd + 4, true), 0x004e4942);
  const binStart = jsonEnd + 8;
  assert.equal(binStart + data.getUint32(jsonEnd, true), bytes.byteLength);
  return doc.nodes.map((node) => {
    const primitives = doc.meshes[node.mesh]!.primitives;
    let minX = Infinity, maxX = -Infinity, vertices = 0;
    for (const primitive of primitives) {
      const a = doc.accessors[primitive.attributes.POSITION]!;
      const view = doc.bufferViews[a.bufferView]!;
      assert.equal(a.type, "VEC3");
      assert.equal(a.componentType, 5126);
      assert.ok(a.count > 0);
      const stride = view.byteStride ?? 12;
      const offset = a.byteOffset ?? 0;
      const start = binStart + (view.byteOffset ?? 0) + offset;
      assert.ok(offset + (a.count - 1) * stride + 12 <= view.byteLength);
      for (let i = 0; i < a.count; i++) {
        const x = data.getFloat32(start + i * stride, true);
        assert.ok(Number.isFinite(x));
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
      }
      vertices += a.count;
    }
    assert.ok(vertices > 0);
    return { id: node.extras.mutinybimId, vertices, minX, maxX };
  });
}

// Use a whole-model write as an independent map of stable native ids to STEP GlobalIds.
const fullStart = performance.now();
const whole = exportIfc(base);
const wholeFile = readStep(whole.text);
assert.deepEqual(danglingReferences(wholeFile), []);
const fullMs = millis(fullStart);
const native = new Map(Object.entries(whole.report.globalIds).map(([id, guid]) => [guid, id]));
const reached = new Set<string>();
const entries = [];
for (const item of cases) {
  const slab = model.elements[item.slab], route = model.elements[item.route];
  assert.equal(slab?.kind, "slab");
  assert.equal(route?.kind, "run_segment");
  if (slab?.kind !== "slab" || route?.kind !== "run_segment") throw new Error("Missing selected native source geometry");
  assert.equal(slab.placement?.kind === "area" ? slab.placement.levelId : null, "L1");
  assert.equal(route.systemId, item.system);
  const routeStart = performance.now();
  const nodes = new Set([item.route]);
  let lengthMm = 0, segments = 0;
  for (const id of nodes) {
    assert.ok(!reached.has(id), "The two physical networks intersect at " + id);
    const el = model.elements[id];
    if (el?.kind === "run_segment" || el?.kind === "run_fitting") {
      assert.equal(el.systemId, item.system);
      if (el.kind === "run_segment") {
        for (const end of [el.start, el.end]) assert.ok(end.x >= item.x[0] * 1000 && end.x <= item.x[1] * 1000, el.id);
        lengthMm += Math.hypot(el.start.x - el.end.x, el.start.y - el.end.y, el.start.z - el.end.z);
        segments++;
      }
    }
    for (const next of runNeighbours(model.elements, id)) nodes.add(next);
  }
  assert.equal(segments, item.segments);
  assert.ok(lengthMm > 0);
  for (const id of nodes) reached.add(id);
  const routeProof = { id: item.route, systemId: item.system, nodes: nodes.size, segments, chordLengthMm: Math.round(lengthMm), ms: millis(routeStart) };

  const analysisStart = performance.now();
  const spaceIds = new Set(item.spaces);
  const analysis = extractThermalEnvelopeAndAssumptions(model, { spaceIds });
  assert.deepEqual(analysis.spaceAssumptions.map(s => s.spaceId).sort(), [...spaceIds].sort());
  assert.ok(analysis.surfaces.length > 0 && analysis.surfaces.every(s => spaceIds.has(s.spaceId)));
  const areas = analysis.spaceAssumptions.map(({ spaceId, spaceName, areaM2 }) => ({ spaceId, spaceName, areaM2 }));
  assert.ok(areas.every(s => s.areaM2 > 0));
  const envelope = { areas, surfaces: analysis.surfaces.length, ms: millis(analysisStart) };
  const ids = [item.slab, item.route].sort();
  const meshStart = performance.now();
  const input = { ...base, scope: { kind: "elements" as const, ids: ids.map(asElementId) } };
  const mesh = exportTo("glb", input);
  assert.deepEqual(mesh.row.scope, input.scope);
  assert.deepEqual(mesh.row.meshManifest?.included, { count: 2, ids });
  assert.equal(mesh.row.meshManifest?.unit, "m");
  assert.equal(mesh.row.meshManifest?.upAxis, "y");
  const glb = reopenGlb(mesh.bytes);
  assert.deepEqual(glb.map(({ id }) => id).sort(), ids);
  assert.ok(glb.every(({ minX, maxX }) => minX >= item.x[0] && maxX <= item.x[1]), `${item.building} leaked geometry outside the asserted x band`);
  assert.equal(mesh.row.digest, `sha256:${sha(mesh.bytes)}`);
  const meshMs = millis(meshStart);

  const ifcStart = performance.now();
  const artifact = exportTo("ifc", input);
  assert.deepEqual(artifact.row.scope, input.scope);
  assert.equal(artifact.row.digest, "sha256:" + sha(artifact.bytes));
  const file = readStep(new TextDecoder().decode(artifact.bytes));
  assert.deepEqual(danglingReferences(file), []);
  const counts = entityCounts(file);
  const roots = rootedEntities(file);
  const written = roots.flatMap(r => native.has(r.globalId) ? [native.get(r.globalId)!] : []).sort();
  assert.deepEqual(written, ["site", "L1", ...ids].sort());
  assert.equal(roots.find(r => r.globalId === whole.report.globalIds.site)?.type, "IFCSITE");
  assert.equal(counts.IFCSLAB, 1);
  assert.equal(counts.IFCCOVERING ?? 0, route.insulation ? 1 : 0);
  assert.equal(counts.IFCBUILDINGELEMENTPROXY ?? 0, 0);
  assert.equal(counts[item.routeEntity], 1);
  assert.equal(counts.IFCBUILDINGSTOREY, 1);
  for (const id of ids) {
    const root = roots.find(r => r.globalId === whole.report.globalIds[id]);
    assert.ok(root, id);
    assert.equal(file.entities.get(root.id)?.args[6]?.kind, "ref", "Missing product geometry for " + id);
  }
  const ifc = { written, routeEntity: item.routeEntity, coveringCount: counts.IFCCOVERING ?? 0, byteLength: artifact.bytes.length, digest: artifact.row.digest, ms: millis(ifcStart) };

  const planStart = performance.now();
  const svg = sceneToSvg(buildViewScene(model, item.plan).scene);
  assert.match(svg, item.positive);
  assert.doesNotMatch(svg, item.negative);
  const planMs = millis(planStart);

  const pdfStart = performance.now();
  const pdf = await renderDrawingSet(model, { projectName: project.name, title: item.sheet, renderer: "campus-matrix", snapshotSha256: before,
    noteFonts: nodeNoteFonts(), sheets: [item.sheet] });
  assert.deepEqual(pdf.sheets.map(({ number }) => number), [item.sheet]);
  assert.equal((await PDFDocument.load(pdf.pdf.bytes)).getPageCount(), 1);
  assert.equal(pdf.sheets[0]?.views.length, 1);
  const pdfMs = millis(pdfStart);
  entries.push({ building: item.building, route: routeProof, envelope, ifc, mesh: { glb, ms: meshMs, byteLength: mesh.bytes.byteLength, digest: mesh.row.digest },
    plan: { id: item.plan, ms: planMs, svgSha256: sha(svg) }, singleSheet: { number: item.sheet, pages: 1, views: pdf.sheets[0]!.views, ms: pdfMs } });
}

// A named sheet can still contain two scopes. Page selection is not a geometry filter.
const sharedStart = performance.now();
const shared = await renderDrawingSet(model, { projectName: project.name, title: "A-151", renderer: "campus-matrix", snapshotSha256: before,
  noteFonts: nodeNoteFonts(), sheets: ["A-151"] });
assert.equal((await PDFDocument.load(shared.pdf.bytes)).getPageCount(), 1);
assert.equal(shared.sheets[0]?.views.length, 2);
assert.ok(shared.sheets[0]?.views.some((name) => /Unified Campus Overall Plan/.test(name)));
const sharedMs = millis(sharedStart);

// A shared level, missing id or mixed unsupported selection must never broaden the request.
for (const scope of [
  { kind: "level", levelId: asElementId("L1") },
  { kind: "elements", ids: [] },
  { kind: "elements", ids: ["slab-l1-main", "no-such-product"].map(asElementId) },
  { kind: "elements", ids: ["slab-dh-l1", "view-plan-l1"].map(asElementId) },
] as const) {
  assert.throws(() => exportTo("ifc", { ...base, scope }), (err) => err instanceof ExportTargetError && /Nothing was written/.test(err.message));
}
const sectionStart = performance.now();
const section = sceneToSvg(buildViewScene(model, "view-sec-ew").scene);
assert.match(section, />LEVEL 1<\//);
assert.match(section, />LEVEL 2<\//);
assert.doesNotMatch(section, /DATA HALL (01|02)/);
const sectionMs = millis(sectionStart);
assert.equal(sha(JSON.stringify(model)), before, "The readback matrix must not change the native seed");
const { sectionPackage } = await import("./verify-anchored-section.mts");
assert.equal(sectionPackage.source.sha256, before);
console.log(JSON.stringify({ kind: "synthetic-campus-output-matrix", totalMs: millis(since), sectionPackage, source: { id: model.modelId, revision: model.revision, elementCount: Object.keys(model.elements).length, seedMs },
  buildings: entries, controls: { hallMixedSheet: { number: "A-151", checkedViews: shared.sheets[0]?.views, ms: sharedMs, buildingOnly: false },
    studioSection: { id: "view-sec-ew", ms: sectionMs, svgSha256: sha(section) }, hallSection: sectionPackage.section.id,
    wholeIfc: { ms: fullMs, bytes: whole.bytes.length }, refusedIfcScopes: 4, analysis: "space-filtered envelope rows", sourceWritten: false } }, null, 2));
