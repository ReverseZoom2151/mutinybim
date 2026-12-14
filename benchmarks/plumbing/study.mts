// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { roundBore, runNeighbours } from "@permitzip/bim-kernel";
import { checks, defineScript, runScript, sliceModel } from "@permitzip/bim-script";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { applyChangeset, planCommit, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";

const features = new Set<string>(SERVER_FEATURES);
export function save(head: ModelState, command: Command): ModelState {
  const d = withUpgradePolicy(feature => features.has(feature), () => planCommit(head, [], {
    idempotencyKey: "study-" + head.revision, baseRevision: head.revision,
    actor: { id: "study", name: "Synthetic plumbing study", kind: "human" }, command,
  }, () => "2026-12-06T00:00:00.000Z", []));
  if (!d.ok) throw new Error(d.error.message);
  return applyChangeset(head, d.changeset);
}

export const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
export const water = "dcw-riser-s3", drain = "san-lav3-s4", slabId = "slab-l2-main";
export function retain(folder: string, label: string, head: ModelState): ModelState {
  const name = join(folder, label + ".json");
  const json = JSON.stringify(head);
  writeFileSync(name, json, { flag: "wx" });
  const bytes = readFileSync(name);
  assert.equal(sha(bytes), sha(json));
  return JSON.parse(bytes.toString()) as ModelState;
}

function coordinate(head: ModelState, offset: number) {
  const deck = head.elements[slabId];
  assert.ok(deck?.kind === "slab" && deck.placement?.kind === "area");
  const rings = deck.placement.holes;
  assert.ok(rings && rings.length === 3);
  // Copy the demo bore profile for the study. No sizing rule or permission to cut.
  const holes = [[...rings[0]!], rings[1]!.map(p => ({ ...p, y: p.y + offset })), [...rings[2]!],
    roundBore({ x: 3353, y: 6401 }, 101.6)];
  return save(head, { type: "set_element_placement", elementId: slabId, placement: { ...deck.placement, outline: [...deck.placement.outline], holes } });
}

async function review(model: ModelState, revision: number = model.revision) {
  const script = defineScript({
    kind: "layout", reads: { levels: true, ids: [water, drain, slabId] }, parameters: {},
    run(ctx) {
      for (const pipeId of [water, drain]) {
        ctx.report(pipeId, checks.reviewPipeSlabCrossing(ctx, { pipeId, slabId, modelId: model.modelId, revision }));
      }
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), scriptHash: "deck-study", values: {} });
  assert.equal(result.kind, "edits");
  assert.deepEqual(result.batches, []);
  assert.equal(result.report?.length, 2);
  return result.report!.map(r => r.value as { status: string; pipe: { id: string; systemId: string }; slab: { id: string };
    lowerFaceMm: { x: number; y: number; z: number }; upperFaceMm: { x: number; y: number; z: number } });
}

function walk(model: ModelState, id: string, system: string, target: string) {
  const queue = new Set([id]);
  const fittings: string[] = [];
  for (const node of queue) {
    const el = model.elements[node];
    if (el?.kind !== "run_segment" && el?.kind !== "run_fitting") continue;
    assert.equal(el.systemId, system);
    if (el.kind === "run_fitting") fittings.push(node);
    for (const next of runNeighbours(model.elements, node)) queue.add(next);
  }
  assert.ok(queue.has(target) && fittings.length > 0);
  return fittings.sort();
}

export async function variants(folder: string, prepare: (model: ModelState) => ModelState = model => model) {
  mkdirSync(folder, { recursive: true });
  const initial = prepare(createShowcaseDemoModel("plumbing-study"));
  const inBore = "axis_through_modeled_opening", solid = "axis_through_slab_material";
  assert.deepEqual((await review(initial)).map(x => x.status), [inBore, solid]);
  const original = retain(folder, "A", coordinate(initial, 0));
  const shifted = save(initial, { type: "drag_run", elementId: water, delta: { x: 0, y: -300, z: 0 } });
  assert.deepEqual((await review(shifted)).map(x => x.status), [solid, solid]);
  const revised = retain(folder, "B", coordinate(shifted, -300));
  assert.deepEqual((await review(revised, original.revision)).map(x => x.status), ["unavailable", "unavailable"]);
  const results = [];
  for (const [label, model, y] of [["A", original, 5974], ["B", revised, 5674]] as const) {
    const rows = await review(model);
    for (const [i, id, system, x, atY] of [[0, water, "sys-dcw", 1707, y], [1, drain, "sys-san", 3353, 6401]] as const) {
      const row = rows[i]!;
      assert.equal(row.status, inBore);
      assert.equal(row.slab.id, slabId);
      assert.equal(row.pipe.id, id);
      assert.equal(row.pipe.systemId, system);
      assert.deepEqual(row.lowerFaceMm, { x, y: atY, z: 3455 });
      assert.deepEqual(row.upperFaceMm, { x, y: atY, z: 3658 });
    }
    const branch = model.elements["san-lav3-s5"];
    assert.ok(branch?.kind === "run_segment");
    const fall = branch.start.z - branch.end.z, run = branch.start.y - branch.end.y;
    assert.ok(Math.abs(fall - 6.354) < 0.001 && run === 305);
    const waterFittings = walk(model, water, "sys-dcw", "dcw-riser-s6");
    const sanitaryFittings = walk(model, drain, "sys-san", "san-stack-s2");
    results.push({ label, modelId: model.modelId, revision: model.revision, sha256: sha(JSON.stringify(model)), rows,
      waterFittings, sanitaryFittings, branch: { id: branch.id, fallMm: fall, runMm: run } });
  }
  for (const [id, el] of Object.entries(original.elements)) {
    if ((el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId !== "sys-dcw") assert.deepEqual(revised.elements[id], el);
  }
  assert.deepEqual(results[0]!.waterFittings, results[1]!.waterFittings);
  assert.deepEqual(results[0]!.sanitaryFittings, results[1]!.sanitaryFittings);
  return { original, revised, results };
}
