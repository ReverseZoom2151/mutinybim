/** @jest-environment node */
import { executeCommand, planCommit, previewCreationPhase, previewDemolitionPhase, previewGroupAssignment, withUpgradePolicy, type Command, type ModelState } from "../src";
import { modelWith, wall } from "./a13b-fixtures";

function fixture(): ModelState {
  const walls = ["eligible", "held", "already", "element-lock"].map((id, i) => wall(id, { x: 0, y: i * 1200 }, { x: 5000, y: i * 1200 }));
  let model = modelWith(walls);
  const steps: readonly Command[] = [
    { type: "create_group", groupId: "target", name: "Target" },
    { type: "create_group", groupId: "locked-group", name: "Hold" },
    { type: "assign_elements_to_group", groupId: "target", ids: ["already"] },
    { type: "assign_elements_to_group", groupId: "locked-group", ids: ["held"] },
    { type: "set_element_phases", ids: ["eligible"], phaseCreated: "phase-existing" },
    { type: "lock_group", groupId: "locked-group", locked: true },
    { type: "set_element_locks", ids: ["element-lock"], locked: true },
  ];
  for (const command of steps) {
    const next = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!next.ok) throw new Error(next.error.message);
    model = next.model;
  }
  return model;
}

it("reports and excludes incompatible, missing, locked and already assigned records, then changes only groupId", () => {
  const model = fixture();
  const reviewed = previewGroupAssignment(model, ["eligible", "held", "already", "element-lock", "L1", "missing", "eligible"], "target");
  if (!reviewed.ok || !reviewed.command) throw new Error("Expected an eligible subset");
  expect(reviewed).toMatchObject({ total: 6, unchanged: 1, locked: 2, unavailable: 2, command: { ids: ["eligible"], groupId: "target" } });
  const before = model.elements.eligible;
  expect(before).toMatchObject({ phaseCreated: "phase-existing" });
  expect(before?.groupId).toBeUndefined();
  const result = executeCommand(model, reviewed.command);
  if (!result.ok) throw new Error(result.error.message);
  expect(result.changedIds).toEqual(["eligible"]);
  expect(result.model.elements.eligible).toEqual({ ...before, groupId: "target" });
  for (const id of ["held", "already", "element-lock", "L1"]) expect(result.model.elements[id]).toBe(model.elements[id]);
  expect(model.elements.eligible).toBe(before);
});

it("offers no edit if no selected record needs or can take a change, and refuses a locked or missing destination", () => {
  const model = fixture();
  expect(previewGroupAssignment(model, ["already", "held"], "target")).toMatchObject({ ok: true, command: null, unchanged: 1, locked: 1 });
  expect(previewGroupAssignment(model, ["eligible"], "locked-group")).toEqual({ ok: false, message: expect.stringMatching(/locked/) });
  expect(previewGroupAssignment(model, ["eligible"], "missing")).toEqual({ ok: false, message: expect.stringMatching(/no longer available/) });
});

it("reviews Built in without claiming other fields, excludes order conflicts, and uses the existing undo path", () => {
  let model = fixture();
  for (const command of [
    { type: "create_phase", phaseId: "review-renewal", name: "Renewal", after: "phase-new" },
    { type: "set_element_phases", ids: ["already"], phaseCreated: "review-renewal" },
    { type: "set_element_phases", ids: ["eligible"], phaseDemolished: "review-renewal" },
  ] as const satisfies readonly Command[]) {
    const next = executeCommand(model, command);
    if (!next.ok) throw new Error(next.error.message);
    model = next.model;
  }
  const early = wall("early", { x: 0, y: 6800 }, { x: 5000, y: 6800 });
  model = { ...model, elements: { ...model.elements, early: { ...early, phaseCreated: "phase-existing", phaseDemolished: "phase-new" } } };
  const ids = ["eligible", "held", "already", "element-lock", "early", "L1", "missing", "eligible"];
  const reviewed = previewCreationPhase(model, ids, "review-renewal");
  if (!reviewed.ok || !reviewed.command) throw new Error("Expected an eligible subset");
  expect(reviewed).toMatchObject({
    total: 7, phaseName: "Renewal", unchanged: 1, locked: 2, unavailable: 2, phaseOrder: 1,
    previous: [
      { phaseId: "phase-existing", count: 2 }, { phaseId: "phase-new", count: 2 }, { phaseId: "review-renewal", count: 1 },
    ],
  });
  expect(reviewed.command).toEqual({ type: "set_element_phases", ids: ["eligible"], phaseCreated: "review-renewal" });
  expect(previewCreationPhase(model, ["already", "held", "early"], "review-renewal")).toMatchObject({ ok: true, command: null, unchanged: 1, locked: 1, phaseOrder: 1 });
  expect(previewCreationPhase(model, ["eligible"], "missing")).toEqual({ ok: false, message: expect.stringMatching(/no longer available/) });
  const actor = { id: "synthetic-editor", name: "Synthetic editor", kind: "human" as const };
  const now = () => "2026-12-03T00:00:00.000Z";
  const before = model.elements.eligible!;
  const apply = planCommit(model, [], { actor, baseRevision: model.revision, idempotencyKey: "phase-apply", command: reviewed.command }, now);
  if (!apply.ok) throw new Error(apply.error.message);
  expect(apply.model.elements.eligible).toMatchObject({ phaseCreated: "review-renewal", phaseDemolished: before.phaseDemolished });
  expect(apply.model.elements.eligible?.groupId).toBe(before.groupId);
  expect(apply.changeset.authored.map(({ field }) => field)).toEqual(["org.phaseCreated"]);
  for (const id of ["held", "already", "element-lock", "early", "L1"]) expect(apply.model.elements[id]).toBe(model.elements[id]);
  const undo = planCommit(apply.model, [], {
    actor, baseRevision: apply.model.revision, idempotencyKey: "phase-undo", command: { type: "undo", revision: apply.changeset.revision },
  }, now, [apply.changeset]);
  if (!undo.ok) throw new Error(undo.error.message);
  expect(undo.model.elements.eligible).toMatchObject({ phaseCreated: before.phaseCreated, phaseDemolished: before.phaseDemolished });
  expect(undo.model.elements.eligible?.groupId).toBe(before.groupId);
});

it("changing one phase field never normalizes an unstated or forward-unknown sibling", () => {
  const base = fixture();
  const before = base.elements.eligible!;
  const model = { ...base, elements: { ...base.elements, eligible: { ...before, phaseDemolished: "unknown-demolition" } } };
  const review = previewCreationPhase(model, ["eligible"], "phase-new");
  if (!review.ok || !review.command) throw new Error("Expected one Built in change");
  const result = executeCommand(model, review.command);
  if (!result.ok) throw new Error(result.error.message);
  expect(result.model.elements.eligible?.phaseCreated).toBeUndefined();
  expect(result.model.elements.eligible?.phaseDemolished).toBe("unknown-demolition");
  expect(result.authored.map(({ field }) => field)).toEqual(["org.phaseCreated"]);
});

it("previews the exact eligible demolition subset, then writes and undoes only that field", () => {
  let model = fixture();
  for (const command of [
    { type: "create_phase", phaseId: "review-later", name: "Later work", after: "phase-new" },
    { type: "set_element_phases", ids: ["already"], phaseCreated: "review-later" },
    { type: "assign_elements_to_group", groupId: "target", ids: ["eligible"] },
  ] as const satisfies readonly Command[]) {
    const next = executeCommand(model, command);
    if (!next.ok) throw new Error(next.error.message);
    model = next.model;
  }
  const ids = ["eligible", "held", "already", "element-lock", "L1", "missing", "eligible"];
  const reviewed = previewDemolitionPhase(model, ids, "phase-new");
  if (!reviewed.ok || !reviewed.command) throw new Error("Missing eligible demolition subset");
  expect(reviewed).toMatchObject({ total: 6, phaseName: "New construction", locked: 2, unavailable: 2, phaseOrder: 1,
    previous: [{ phaseId: null, name: "Not demolished", count: 4 }], command: { ids: ["eligible"], phaseDemolished: "phase-new" } });
  expect(reviewed.command).not.toHaveProperty("phaseCreated");
  const actor = { id: "synthetic-editor", name: "Synthetic editor", kind: "human" as const };
  const before = model.elements.eligible!;
  const apply = planCommit(model, [], { actor, baseRevision: model.revision, idempotencyKey: "demo-apply", command: reviewed.command });
  if (!apply.ok) throw new Error(apply.error.message);
  expect(apply.model.elements.eligible).toMatchObject({ phaseCreated: before.phaseCreated, groupId: before.groupId, phaseDemolished: "phase-new" });
  expect(apply.changeset.authored.map(({ field }) => field)).toEqual(["org.phaseDemolished"]);
  for (const id of ["held", "already", "element-lock", "L1"]) expect(apply.model.elements[id]).toBe(model.elements[id]);
  const undo = planCommit(apply.model, [], {
    actor, baseRevision: apply.model.revision, idempotencyKey: "demo-undo", command: { type: "undo", revision: apply.changeset.revision },
  }, undefined, [apply.changeset]);
  if (!undo.ok) throw new Error(undo.error.message);
  expect(undo.model.elements.eligible?.phaseDemolished).toBeUndefined();
  expect(undo.model.elements.eligible).toMatchObject({ phaseCreated: before.phaseCreated, groupId: before.groupId });
});

it("does not mistake an unread saved demolition phase for a cleared one", () => {
  const base = fixture();
  const el = { ...base.elements.eligible!, phaseCreated: "unknown-built", phaseDemolished: "unknown-demolition" };
  const model: ModelState = { ...base, elements: { ...base.elements, eligible: el } };
  expect(previewDemolitionPhase(model, ["eligible"], "unknown-demolition")).toMatchObject({ ok: false });
  const review = previewDemolitionPhase(model, ["eligible", "already"], null);
  if (!review.ok || !review.command) throw new Error("Explicit clear must include the saved phase");
  expect(review.previous.map(({ phaseId }) => phaseId)).toEqual(["unknown-demolition", null]);
  expect(review.command).toEqual({ type: "set_element_phases", ids: ["eligible"], phaseDemolished: null });
  const after = executeCommand(model, review.command);
  if (!after.ok) throw new Error(after.error.message);
  expect(after.model.elements.eligible).not.toHaveProperty("phaseDemolished");
  expect(after.model.elements.eligible?.phaseCreated).toBe("unknown-built");
  expect(after.model.elements.already).toBe(model.elements.already);
});
