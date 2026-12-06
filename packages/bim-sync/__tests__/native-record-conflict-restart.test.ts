/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyChangeset, asRevision, canonicalJson, DEFAULT_SETTINGS, planCommit, withUpgradePolicy,
  type Command, type MergeApprovalRecord, type ModelState, type Responsibility } from "@permitzip/bim-kernel";
import { InMemoryBranchHost, MERGE_WORDS, serverProtocol, type MergeApprovalSource, type MergeServerMessage } from "../src";
import { attach, avery, expectAnswer, jordan, settle } from "./support/b8-branch-host";

const stamp = "2026-12-06T00:00:00.000Z";
const modelId = "synthetic-record-conflict";
const wallId = "witness-wall";
const neighborId = "neighbor-wall";
const groupId = "review-fixture-group";
const proposalId = "77777777-7777-4777-8777-777777777777";
const responsibility: Responsibility = { id: "88888888-8888-4888-8888-888888888888", discipline: "architecture", acceptedAt: stamp,
  party: { kind: "person", ref: "fixture-reviewer", label: "Fixture reviewer" } };
const negotiated = new Set(serverProtocol().features);

function seed() {
  let model: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const wall = (elementId: string, y: number): Command => ({ type: "create_element", kind: "wall", elementId, levelId: "ground",
    placement: { kind: "line", start: { x: 0, y }, end: { x: 5000, y } }, size: { thicknessMm: 180, heightMm: 2600 } });
  const commands: Command[] = [{ type: "create_level", levelId: "ground", name: "Ground", elevationMm: 0 }, wall(wallId, 0), wall(neighborId, 6000),
    { type: "create_group", groupId, name: "Fixture review group" }];
  for (const [i, command] of commands.entries()) {
    const result = withUpgradePolicy((feature) => negotiated.has(feature), () => planCommit(model, [], {
      actor: avery, baseRevision: model.revision, idempotencyKey: `synthetic-base-${i}`, command,
    }, () => stamp));
    if (!result.ok) throw new Error(result.error.message);
    model = applyChangeset(model, result.changeset);
  }
  return model;
}

function only<T extends MergeServerMessage["type"]>(m: MergeServerMessage, kind: T): Extract<MergeServerMessage, { type: T }> {
  if (m.type !== kind) throw new Error(`expected ${kind}, got ${JSON.stringify(m)}`);
  return m as Extract<MergeServerMessage, { type: T }>;
}

interface ReviewFixture {
  branchId: string;
  approval: MergeApprovalRecord | null;
}
function recordsFor(fixture: ReviewFixture): MergeApprovalSource {
  const common = () => ({ responsibilities: [responsibility], approvals: fixture.approval ? [fixture.approval] : [], leads: [], rules: {} });
  return {
    responsibilitiesFor: async () => common(),
    proposalFor: async ({ proposalId: id }) => id === proposalId ? { ...common(),
      proposal: { id, baseModelId: modelId, branchId: fixture.branchId, status: "open", proposedBy: avery.id } } : null,
  };
}

async function reopen(host: InMemoryBranchHost, fixture: ReviewFixture) {
  const dir = await mkdtemp(join(tmpdir(), "mutiny-record-conflict-"));
  const file = join(dir, "saved.json");
  try {
    const archived = { history: await host.snapshot(), approvalFixture: fixture };
    await writeFile(file, JSON.stringify(archived), { flag: "wx" });
    const saved = JSON.parse(await readFile(file, "utf8")) as typeof archived;
    // The test provides the separately stored approval fixture, not a restored user session or token.
    return await InMemoryBranchHost.start(await host.main.store.head(), {}, recordsFor(saved.approvalFixture), {}, saved.history);
  } finally {
    await unlink(file).catch((err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") throw err; });
    await rmdir(dir);
  }
}

function wall(model: ModelState, id: string) {
  const result = model.elements[id];
  if (result?.kind !== "wall") throw new Error(`missing ${id}`);
  return result;
}

async function fixture(mainCommand: Command) {
  const base = seed();
  const records: ReviewFixture = { branchId: "", approval: null };
  const host = await InMemoryBranchHost.start(base, {}, recordsFor(records));
  const main = attach(host.main.hub, jordan, "witness-main", { modelId });
  await settle();
  const created = expectAnswer(await main.client.request({ type: "branch_create", name: "Fixture record option" }), "branch_saved");
  records.branchId = created.branch.branchId;
  const branch = await host.open(created.branch.modelId);
  if (!branch) throw new Error("branch not available");
  const copy = attach(branch.hub, avery, "witness-copy", { modelId: created.branch.modelId });
  await settle();
  copy.client.submit({ type: "assign_elements_to_group", ids: [wallId], groupId });
  await settle();
  expect(copy.outcomes).toMatchObject([{ status: "committed" }]);
  const reviewed = only(await copy.client.mergeRequest({ type: "merge_preview" }), "merge_preview_result").preview;
  expect(reviewed.conflicts).toEqual([]);
  expect(reviewed.parts.map(({ elementIds }) => elementIds)).toEqual([[wallId]]);
  if (!reviewed.parts[0]) throw new Error("missing reviewed part");
  records.approval = { responsibilityId: responsibility.id, approverRef: responsibility.party.ref, approverLabel: responsibility.party.label,
    decision: "approved", seenBranchHead: reviewed.branchHead, decidedAt: stamp, deltaDigest: reviewed.parts[0].deltaDigest };
  main.client.submit(mainCommand);
  await settle();
  expect(main.outcomes).toMatchObject([{ status: "committed" }]);
  const mainHead = await host.main.store.head();
  const branchHead = await branch.store.head();
  const mainWrite = (await host.main.store.changesSince(base.revision)).at(-1);
  const branchWrite = (await branch.store.changesSince(base.revision)).at(-1);
  expect(branchWrite?.authored).toEqual([{ elementId: wallId, field: "org.groupId", value: groupId }]);
  const before = only(await copy.client.mergeRequest({ type: "merge_preview" }), "merge_preview_result").preview;
  const fresh = await reopen(host, records);
  const branchAfterRestart = await fresh.open(created.branch.modelId);
  if (!branchAfterRestart) throw new Error("same branch did not reopen");
  expect(canonicalJson(await fresh.main.store.head())).toBe(canonicalJson(mainHead));
  expect(canonicalJson(await branchAfterRestart.store.head())).toBe(canonicalJson(branchHead));
  const reopened = attach(branchAfterRestart.hub, avery, "witness-copy-after-restart", { modelId: created.branch.modelId });
  await settle();
  const after = only(await reopened.client.mergeRequest({ type: "merge_preview" }), "merge_preview_result").preview;
  expect(after).toEqual(before);
  expect(after).toMatchObject({ baseRevision: base.revision, mainHead: mainHead.revision, branchHead: branchHead.revision });
  const apply = () => reopened.client.mergeRequest({ type: "merge_apply", proposalId });
  return { fresh, mainHead, mainWrite, branchHead, branch: branchAfterRestart, branchId: created.branch.modelId, reviewed, after, apply,
    land: async () => only(await apply(), "merge_apply_result") };
}

it("retains the exact same-record conflict across restart when only separate authored fields changed", async () => {
  const f = await fixture({ type: "move_wall", wallId, delta: { x: 700, y: 0 }, disjoin: true });
  expect(f.mainWrite?.authored.map(({ elementId, field }) => [elementId, field])).toEqual([[wallId, "start"], [wallId, "end"]]);
  expect(wall(f.mainHead, wallId).start).toEqual({ x: 700, y: 0 });
  expect(wall(f.mainHead, wallId).groupId).toBeUndefined();
  expect(wall(f.branchHead, wallId).start).toEqual({ x: 0, y: 0 });
  expect(wall(f.branchHead, wallId).groupId).toBe(groupId);
  expect(f.after.parts.map(({ elementIds }) => elementIds)).toEqual([[wallId]]);
  expect(f.after.parts[0]?.deltaDigest).toBe(f.reviewed.parts[0]?.deltaDigest);
  expect(f.after.conflicts).toEqual([{ elementId: wallId,
    words: "Main and this branch both changed wall witness-wall, differently. Make the branch match Main or redo the change on the branch, then propose again." }]);
  expect(await f.land()).toMatchObject({ landed: [], waiting: [{ discipline: "architecture", words: "Architecture has a conflict with Main to resolve on the branch first." }], allLanded: false });
  expect(canonicalJson(await f.fresh.main.store.head())).toBe(canonicalJson(f.mainHead));
  expect(await f.fresh.main.store.changesSince(f.mainHead.revision)).toEqual([]);
  expect(f.fresh.registry.stateOf(f.branchId)).toBe("open");
  expect(canonicalJson(await f.branch.store.head())).toBe(canonicalJson(f.branchHead));
});

it("lands the approved record once after restart when Main edited only the neighboring wall", async () => {
  const f = await fixture({ type: "move_wall", wallId: neighborId, delta: { x: 700, y: 0 }, disjoin: true });
  expect(f.after.conflicts).toEqual([]);
  expect(f.after.parts[0]?.deltaDigest).toBe(f.reviewed.parts[0]?.deltaDigest);
  const applied = await f.land();
  expect(applied).toMatchObject({ landed: [{ elementIds: [wallId], revision: f.mainHead.revision + 1,
    deltaDigest: f.reviewed.parts[0]?.deltaDigest }], waiting: [], allLanded: true });
  const head = await f.fresh.main.store.head();
  expect(wall(head, wallId).groupId).toBe(groupId);
  expect(wall(head, wallId).start).toEqual({ x: 0, y: 0 });
  expect(wall(head, neighborId).start).toEqual({ x: 700, y: 6000 });
  for (const id of Object.keys(f.mainHead.elements)) if (id !== wallId) expect(head.elements[id]).toEqual(f.mainHead.elements[id]);
  expect(await f.fresh.main.store.changesSince(f.mainHead.revision)).toMatchObject([{ elements: [{ id: wallId }] }]);
  expect(f.fresh.registry.stateOf(f.branchId)).toBe("merged");
  expect(only(await f.apply(), "merge_refused").message).toBe(MERGE_WORDS.branchClosed);
  expect(canonicalJson(await f.fresh.main.store.head())).toBe(canonicalJson(head));
});

it("detects identical assignments already on Main without manufacturing another revision", async () => {
  const f = await fixture({ type: "assign_elements_to_group", ids: [wallId], groupId });
  expect(f.after).toMatchObject({ alreadyOnMain: 1, parts: [], conflicts: [] });
  expect(await f.land()).toMatchObject({ landed: [], allLanded: false });
  expect(canonicalJson(await f.fresh.main.store.head())).toBe(canonicalJson(f.mainHead));
  expect(await f.fresh.main.store.changesSince(f.mainHead.revision)).toEqual([]);
});
