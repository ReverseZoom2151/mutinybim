// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { applyChangeset, asRevision, DEFAULT_SETTINGS, federationActivitiesFromNativeStages, planCommit, prepareFederationMilestone,
  withUpgradePolicy, type Changeset, type Command, type FederationPlan, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import type { reviewNativeFederation } from "../../packages/bim-cli/src/federation-review";
import { modelFileText, parseModelFile } from "../../packages/bim-cli/src/model-file";

// A fresh synthetic folder, not a path to any customer, shared server database or source model.
const dir = await mkdtemp(join(tmpdir(), "mutiny-native-federation-"));
const staging = join(dir, "staging");
const reopened = join(dir, "reopened");
await mkdir(staging);
const cli = fileURLToPath(new URL("../../packages/bim-cli/bin/mutiny.mjs", import.meta.url));
const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const stamp = "2027-01-20T00:00:00.000Z";
const supported = new Set(serverProtocol().features);
const nativeId = "same-local-id";
const stageId = "local-stage";
const day = { archStart: "2027-01-02", archFinish: "2027-01-15", structStart: "2027-02-01", structFinish: "2027-02-15" };
const execs: { readonly label: string; readonly elapsedMs: number }[] = [];

function invoke(label: string, cwd: string, ...args: string[]) {
  const started = performance.now();
  const result = spawnSync(process.execPath, [cli, "federation", ...args, "--json"], { cwd, encoding: "utf8", timeout: 90_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  if (result.error) throw result.error;
  execs.push({ label, elapsedMs: Number((performance.now() - started).toFixed(2)) });
  return result;
}
const writeNew = (folder: string, file: string, text: string) => writeFile(join(folder, file), text, { flag: "wx" });
const retainedFiles = ["architecture-retained.model.json", "structure-retained.model.json"] as const;
const currentFiles = ["architecture-current.model.json", "structure-current.model.json"] as const;
const snapshots = new Map<string, { readonly bytes: Buffer; readonly model: ModelState }>();

function snapshot(discipline: "architecture" | "structure", current: boolean) {
  const arch = discipline === "architecture";
  const wall = (elementId: string, from: number, to: number): Command => ({ type: "create_element", kind: "wall", elementId, levelId: "ground",
    size: { thicknessMm: arch ? 200 : 300, heightMm: arch ? 2500 : 3200 }, placement: { kind: "line", start: { x: from, y: 0 }, end: { x: to, y: 0 } } });
  const commands: Command[] = [
    { type: "create_level", levelId: "ground", name: "Ground", elevationMm: 0 },
    wall(nativeId, 1000, arch ? current ? 5000 : 4000 : current ? 4500 : 3200),
    wall("unselected-geometry", 24000, 26000),
    { type: "add_construction_stage", stageId, name: arch ? "Studio partition plan" : "Service wall plan",
      plannedStart: arch ? day.archStart : day.structStart, plannedFinish: arch ? day.archFinish : day.structFinish },
    { type: "set_construction_stage", elementIds: [nativeId], stageId },
    ...(current ? [{ type: "edit_construction_stage" as const, stageId, name: arch ? "Studio updated partition plan" : "Service updated wall plan" }] : []),
  ];
  let model: ModelState = { modelId: discipline, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const history: Changeset[] = [];
  for (const [i, command] of commands.entries()) {
    const planned = withUpgradePolicy((feature) => supported.has(feature), () => planCommit(model, [], {
      actor: { id: "synthetic-federation-reviewer", name: "Synthetic federation reviewer", kind: "human" }, baseRevision: model.revision,
      idempotencyKey: `${discipline}-${current ? "new" : "old"}-${i}`, command,
    }, () => stamp, history));
    if (!planned.ok) throw new Error(planned.error.message);
    history.push(planned.changeset);
    model = applyChangeset(model, planned.changeset);
  }
  return model;
}
for (const [files, latest] of [[retainedFiles, false], [currentFiles, true]] as const) {
  for (const [i, file] of files.entries()) {
    await writeNew(staging, file, modelFileText(snapshot(i === 0 ? "architecture" : "structure", latest)));
    const bytes = await readFile(join(staging, file));
    snapshots.set(file, { bytes, model: parseModelFile(bytes.toString("utf8"), file) });
  }
}
const field = JSON.stringify({ fixtureOnly: true, memberId: "member-structure", observedOn: "2027-01-18", state: "in-progress" }) + "\n";
await writeNew(staging, "synthetic-field-note.json", field);
const fieldRef = `synthetic-field-note.json#sha256=${sha(field)}`;

function plan(files: readonly string[], later: boolean): FederationPlan {
  const sources: FederationPlan["sources"] = files.map((name, i) => {
    const { bytes, model } = snapshots.get(name)!;
    return { id: i === 0 ? "arch" : "struct", modelId: model.modelId, revision: model.revision, contentSha256: sha(bytes),
      discipline: i === 0 ? "Architecture" : "Structure", registration: { coordinateSetupId: "shared-synthetic-datum",
        translationMm: i === 0 ? [0, 0, 0] : [10000, 0, 500], rotationDeg: i === 0 ? 0 : 90 } };
  });
  const members: FederationPlan["members"] = [
    { id: "member-architecture", sourceId: "arch", elementId: nativeId, state: "reviewed", reviewRef: later ? "synthetic-arch-recheck-2" : "synthetic-arch-review-1" },
    { id: "member-structure", sourceId: "struct", elementId: nativeId, state: later ? "provisional" : "linked" },
  ];
  const seed: FederationPlan = { projectId: "synthetic-field-separation", frameId: "local-frame", milestoneId: later ? "accepted-route" : "prior-route",
    reviewedOn: later ? "2027-01-20" : "2027-01-14", sources, members, activities: [],
    observations: later ? [{ memberId: "member-structure", date: "2027-01-18", state: "in-progress", evidenceRef: fieldRef }] : [] };
  const fileById = new Map(sources.map((source, i) => [source.id, snapshots.get(files[i]!)!]));
  // Use native 4D stages on independently pinned bytes, not a second hand-entered plan schedule.
  const { activities, unread } = federationActivitiesFromNativeStages(prepareFederationMilestone(seed), {
    bytesFor: (source) => fileById.get(source.id)?.bytes,
    modelFrom: (bytes, source) => parseModelFile(new TextDecoder().decode(bytes), source.id),
  });
  assert.deepEqual(unread, []);
  assert.equal(new Set(activities.map((activity) => activity.id)).size, 2);
  assert.deepEqual(activities.map(({ memberIds, start, finish }) => [memberIds[0], start, finish]),
    [["member-architecture", day.archStart, day.archFinish], ["member-structure", day.structStart, day.structFinish]]);
  return { ...seed, activities: [...activities] };
}
await writeNew(staging, "retained-plan.json", JSON.stringify(plan(retainedFiles, false)));
await writeNew(staging, "current-plan.json", JSON.stringify(plan(currentFiles, true)));
const preparedOld = invoke("prepare retained on disk", staging, "prepare", "retained-plan.json");
assert.equal(preparedOld.status, 0, preparedOld.stderr);
await writeNew(staging, "retained.json", preparedOld.stdout);
const preparedNew = invoke("prepare successor in a fresh process", staging, "prepare", "current-plan.json", "--previous", "retained.json");
assert.equal(preparedNew.status, 0, preparedNew.stderr);
await writeNew(staging, "current.json", preparedNew.stdout);
await rename(staging, reopened);

const argsFor = (first: string = retainedFiles[0]) => ["compare", "retained.json", "current.json", "--retained-first", first, "--retained-second", retainedFiles[1],
  "--current-first", currentFiles[0], "--current-second", currentFiles[1]];
const both = invoke("reopen relocated package and export coordination", reopened, ...argsFor(), "--frame", "current", "--out", "coordination.glb");
assert.equal(both.status, 0, both.stderr);
const coordination = JSON.parse(both.stdout) as Awaited<ReturnType<typeof reviewNativeFederation>>;
assert.deepEqual(coordination.retained.sources.map(({ modelId, revision }) => [modelId, revision]), [["architecture", 5], ["structure", 5]]);
assert.deepEqual(coordination.current.sources.map(({ modelId, revision }) => [modelId, revision]), [["architecture", 6], ["structure", 6]]);
assert.deepEqual(coordination.retained.rows.map((row) => [row.member.state, row.planned, row.observed]),
  [["reviewed", "planned-in-progress", "not-observed"], ["linked", "planned-not-started", "not-observed"]]);
assert.deepEqual(coordination.current.rows.map((row) => [row.member.state, row.planned, row.observed]),
  [["reviewed", "planned-complete", "not-observed"], ["provisional", "planned-not-started", "in-progress"]]);
assert.equal(coordination.current.rows[1]?.evidence?.evidenceRef, fieldRef);
assert.equal(sha(await readFile(join(reopened, "synthetic-field-note.json"))), sha(field));

function boundsOfGLB(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(data.getUint32(0, true), 0x46546c67);
  assert.equal(data.getUint32(4, true), 2);
  assert.equal(data.getUint32(8, true), bytes.byteLength);
  assert.equal(data.getUint32(16, true), 0x4e4f534a);
  const jsonEnd = 20 + data.getUint32(12, true);
  assert.equal(data.getUint32(jsonEnd + 4, true), 0x004e4942);
  const binary = jsonEnd + 8;
  assert.equal(binary + data.getUint32(jsonEnd, true), bytes.byteLength);
  const gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, jsonEnd))) as {
    nodes: { mesh: number; extras: { mutinybimId: string } }[];
    meshes: { primitives: { attributes: { POSITION: number } }[] }[];
    accessors: { bufferView: number; byteOffset?: number; count: number; componentType: number; type: string }[];
    bufferViews: { byteOffset?: number; byteStride?: number; byteLength: number }[];
  };
  return gltf.nodes.map(({ mesh, extras }) => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const primitive of gltf.meshes[mesh]!.primitives) {
      const a = gltf.accessors[primitive.attributes.POSITION]!;
      const view = gltf.bufferViews[a.bufferView]!;
      const offset = a.byteOffset ?? 0, stride = view.byteStride ?? 12;
      assert.equal(a.componentType, 5126);
      assert.equal(a.type, "VEC3");
      assert.ok(a.count > 0 && offset + (a.count - 1) * stride + 12 <= view.byteLength);
      for (let point = 0; point < a.count; point++) for (const axis of [0, 1, 2]) {
        const value = data.getFloat32(binary + (view.byteOffset ?? 0) + offset + point * stride + axis * 4, true);
        assert.ok(Number.isFinite(value));
        min[axis] = Math.min(min[axis]!, value);
        max[axis] = Math.max(max[axis]!, value);
      }
    }
    return { id: extras.mutinybimId, min: min.map((v) => Number(v.toFixed(5))), max: max.map((v) => Number(v.toFixed(5))) };
  });
}
const coordinationBytes = await readFile(join(reopened, "coordination.glb"));
const geometry = boundsOfGLB(coordinationBytes);
assert.equal(coordination.exported?.sha256, sha(coordinationBytes));
assert.deepEqual(geometry, [
  { id: "federation/member-architecture/0", min: [1, 0, -0.1], max: [5, 2.5, 0.1] },
  { id: "federation/member-structure/0", min: [9.85, 0.5, -4.5], max: [10.15, 3.7, -1] },
]);
const fieldView = invoke("restart in observed mode", reopened, ...argsFor(), "--mode", "observed", "--frame", "current", "--out", "observed.glb");
assert.equal(fieldView.status, 0, fieldView.stderr);
const observed = JSON.parse(fieldView.stdout) as typeof coordination;
assert.ok(observed.retained.rows.every((row) => row.geometry === "outside-date-filter"));
assert.deepEqual(observed.current.rows.map((row) => row.geometry), ["outside-date-filter", "included"]);
const observedBytes = await readFile(join(reopened, "observed.glb"));
assert.equal(observed.exported?.sha256, sha(observedBytes));
assert.deepEqual(boundsOfGLB(observedBytes), [geometry[1]]);

// Byte-identical logical data with one extra newline still violates the retained source pin, even when filtered out.
await writeNew(reopened, "tampered.model.json", snapshots.get(retainedFiles[0])!.bytes.toString("utf8") + "\n");
const rejected = invoke("reject hidden changed bytes after restart", reopened, ...argsFor("tampered.model.json"), "--mode", "observed", "--frame", "current", "--out", "refused.glb");
assert.notEqual(rejected.status, 0);
assert.match(rejected.stderr, /do not match its saved source digest/);
await assert.rejects(() => access(join(reopened, "refused.glb")), { code: "ENOENT" });
const collision = invoke("refuse overwriting the existing output", reopened, ...argsFor(), "--frame", "current", "--out", "coordination.glb");
assert.notEqual(collision.status, 0);
assert.match(collision.stderr, /already exists/);
assert.equal(sha(await readFile(join(reopened, "coordination.glb"))), sha(coordinationBytes));
for (const [file, { bytes }] of snapshots) assert.equal(sha(await readFile(join(reopened, file))), sha(bytes));
await writeNew(reopened, "coordination-receipt.json", both.stdout);
await writeNew(reopened, "observed-receipt.json", fieldView.stdout);
console.log(JSON.stringify({ kind: "synthetic-native-federation-restart", folder: reopened, calls: execs, sources: [...snapshots.keys()], geometry,
  observations: { exactFixtureNote: fieldRef, observedMembers: observed.current.rows.filter((row) => row.geometry === "included").map((row) => row.member.id) },
  controls: { hiddenSourceTamperRefused: true, outputOverwriteRefused: true, sourceBytesUnchanged: true },
  notEvaluated: ["field_observation_authenticity", "survey_registration", "editor_playback", "hosted_storage", "access_control"] }, null, 2));
