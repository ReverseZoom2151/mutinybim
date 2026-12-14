// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { defineScript, routes, runScript, sliceModel } from "@permitzip/bim-script";
import { drain, retain, save, sha, variants, water } from "./study.mts";
import { bodies, diagram, plan, type Axis } from "./artifacts.mts";

installFirstPartyAddOns();
const root = process.argv[2];
if (!root) throw new Error("Specify a new output directory.");
const witness = "witness-s1";
const branch = "san-lav3-s5";
const selections = [
  { systemId: "sys-dcw", diagramId: "iso-test", pipeIds: [water, witness] },
  { systemId: "sys-san", diagramId: "view-plumb-iso", pipeIds: [drain, branch] },
];

function prepare(head: ModelState) {
  const riser = head.elements[water];
  assert.ok(riser?.kind === "run_segment" && riser.size.shape === "pipe");
  // Moving an occupied Showcase storey would separate connected equipment.
  // Use a separate witness level and a horizontal water sample on that level.
  let model = save(head, { type: "create_level", levelId: "study", name: "Study", elevationMm: 9500 });
  model = save(model, { type: "create_view", viewId: "study-view", name: "Study plan", viewType: "floor_plan",
    crop: { min: { x: 0, y: 0 }, max: { x: 8000, y: 6000 } }, props: { level: "Study", scale: 48, viewTemplateId: "vt-plumb-water" } });
  model = save(model, { type: "route_run", idPrefix: "witness", levelId: "study", domain: "pipe", size: riser.size,
    system: { id: "sys-dcw", kind: "domestic_cold_water" }, elevationMm: 700, points: [{ x: 2200, y: 3000 }, { x: 6200, y: 3000 }] });
  model = save(model, { type: "create_view", viewId: "iso-test", name: "Water study", viewType: "detail",
    props: { diagram: { kind: "plumbing_isometric", hints: { systemKinds: ["domestic_cold_water"] } } } });
  return save(model, { type: "create_view", viewId: "drain-view", name: "Drain plan", viewType: "floor_plan",
    crop: { min: { x: 2000, y: 5000 }, max: { x: 5000, y: 7500 } },
    props: { level: "Level 1", scale: 24, viewTopMm: 5000, viewBottomMm: 3000, cutHeightMm: 4000, viewTemplateId: "vt-plumb-dwv" } });
}

type Receipt = {
  status: string; revision: number; modelId: string;
  system: { id: string; engineeringBasisDigest: string }; diagram: { id: string };
  items: { id: string; diagramEntries: string[]; nativeGeometry: Axis; quantity: { value: number; unit: string } }[];
};

async function inspect(model: ModelState, label: string) {
  const before = sha(JSON.stringify(model));
  const folder = join(root!, label);
  mkdirSync(folder);
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      for (const spec of selections) ctx.report(spec.systemId, routes.reviewPipeSystemHandoff(ctx, {
        ...spec, modelId: model.modelId, revision: model.revision,
      }));
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), scriptHash: "study", values: {} });
  assert.equal(result.kind, "edits");
  assert.deepEqual(result.batches, []);
  const receipts = result.report!.map(r => r.value as Receipt);
  assert.equal(receipts.length, selections.length);
  const axes: Axis[] = [];
  for (const [i, spec] of selections.entries()) {
    const row = receipts[i]!;
    assert.equal(row.status, "selected_handoff");
    assert.equal(row.modelId, model.modelId);
    assert.equal(row.revision, model.revision);
    assert.equal(row.system.id, spec.systemId);
    assert.equal(row.diagram.id, spec.diagramId);
    assert.deepEqual(row.items.map(item => item.id), [...spec.pipeIds].sort());
    for (const item of row.items) {
      assert.ok(item.diagramEntries.includes("piece:" + item.id));
      assert.equal(item.nativeGeometry.id, item.id);
      const { startMm: a, endMm: b } = item.nativeGeometry;
      assert.equal(item.quantity.unit, "m");
      assert.ok(Math.abs(item.quantity.value * 1000 - Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)) < 0.001);
      axes.push(item.nativeGeometry);
    }
  }
  const projections = axes.map(axis => plan(folder, model, axis.id === water ? "view-plumb-water-l1" :
    axis.id === witness ? "study-view" : "drain-view", axis));
  const meshes = await bodies(folder, model, axes);
  const diagrams = receipts.map(row => diagram(folder, model, row.diagram.id));
  const glb = sha(readFileSync(join(folder, "selection.glb")));
  assert.equal(sha(JSON.stringify(model)), before);
  const report = { label, before, receipts, projections, diagrams, meshes, glb };
  writeFileSync(join(folder, "receipt.json"), JSON.stringify(report, null, 2), { flag: "wx" });
  return report;
}

function untouched(a: ModelState, b: ModelState, allowed: string[]) {
  const changed = [...new Set([...Object.keys(a.elements), ...Object.keys(b.elements)])]
    .filter(id => JSON.stringify(a.elements[id]) !== JSON.stringify(b.elements[id])).sort();
  assert.deepEqual(changed, allowed.sort());
  assert.deepEqual(a.connections, b.connections);
}

const { original, revised: baseline } = await variants(root, prepare);
const system = baseline.elements["sys-dcw"];
assert.ok(system?.kind === "mep_system");
const demand = retain(root, "demand", save(baseline, { type: "set_system_design", systemId: system.id,
  design: { pipe: { demandCurve: "ashrae_a" } } }));
const raised = retain(root, "level", save(demand, { type: "update_level", levelId: "study", elevationMm: 9600 }));
untouched(baseline, demand, ["sys-dcw"]);
const modified = demand.elements[system.id];
assert.ok(modified?.kind === "mep_system");
assert.deepEqual(modified.design, { ...system.design, pipe: { ...system.design?.pipe, demandCurve: "ashrae_a" } });
untouched(demand, raised, ["study", witness]);
const prior = await inspect(original, "original");
const a = await inspect(baseline, "baseline"), b = await inspect(demand, "demand"), c = await inspect(raised, "level");
assert.deepEqual(prior.receipts[1]!.items, a.receipts[1]!.items);
for (const [i, mesh] of prior.meshes.entries()) {
  if (mesh.id === water) {
    assert.notEqual(mesh.vertexDigest, a.meshes[i]!.vertexDigest);
    assert.notEqual(prior.projections[i]!.svg, a.projections[i]!.svg);
  } else {
    assert.deepEqual(mesh, a.meshes[i]);
    assert.deepEqual(prior.projections[i], a.projections[i]);
  }
}
assert.notEqual(a.receipts[0]!.system.engineeringBasisDigest, b.receipts[0]!.system.engineeringBasisDigest);
assert.deepEqual(a.receipts.map(row => row.items), b.receipts.map(row => row.items));
assert.deepEqual(a.receipts[1]!.system, b.receipts[1]!.system);
assert.deepEqual(a.meshes, b.meshes);
assert.equal(a.glb, b.glb);
assert.notEqual(b.glb, c.glb);
assert.deepEqual(a.projections, b.projections);
assert.deepEqual(b.receipts[1]!.items, c.receipts[1]!.items);
assert.deepEqual(b.receipts[0]!.items.find(x => x.id === water), c.receipts[0]!.items.find(x => x.id === water));
assert.deepEqual(b.receipts.map(row => row.system), c.receipts.map(row => row.system));
assert.deepEqual(b.projections, c.projections);
for (const [i, mesh] of b.meshes.entries()) {
  if (mesh.id === witness) assert.notEqual(mesh.vertexDigest, c.meshes[i]!.vertexDigest);
  else assert.deepEqual(mesh, c.meshes[i]);
}
const upper = (r: typeof a) => r.receipts[0]!.items.find(x => x.id === witness)!;
assert.equal(upper(c).nativeGeometry.startMm.z - upper(b).nativeGeometry.startMm.z, 100);
assert.deepEqual(upper(c).quantity, upper(b).quantity);
console.log(JSON.stringify({ cases: [prior, a, b, c], limits: "Modeled axis only. Fabrication and stock excluded. No adopted sizing inputs or purchase quantities." }, null, 2));
