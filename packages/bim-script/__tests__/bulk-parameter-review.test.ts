import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, units, type BulkParameterReview, type BulkParameterReviewSpec } from "@permitzip/bim-script";

const FEATURES = serverProtocol().features;
const KEY = "architecture.is_external";
const REMAINS = "architecture.load_bearing";
const ids = ["change", "same", "locked", "L1", "missing", "change"];

function apply(model: ModelState, cmd: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: asRevision(Number(model.revision) + 1) };
}

function sample(): ModelState {
  let head: ModelState = { modelId: "bulk-native-values", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  head = apply(head, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  head = apply(head, { type: "create_element_type", typeId: "T1", name: "Synthetic wall type", forKinds: ["wall"], values: { [KEY]: true } });
  for (const [i, id] of ["change", "same", "locked"].entries()) {
    head = apply(head, { type: "create_element", kind: "wall", elementId: id, levelId: "L1", typeId: "T1",
      placement: { kind: "line", start: { x: 0, y: 2000 * i }, end: { x: 4000, y: 2000 * i } }, size: { heightMm: 3000, thicknessMm: 200 },
      values: { [KEY]: id === "same", [REMAINS]: id !== "same" } });
  }
  head = apply(head, { type: "create_group", groupId: "review-hold", name: "Hold for review" });
  head = apply(head, { type: "assign_elements_to_group", groupId: "review-hold", ids: ["locked"] });
  return apply(head, { type: "lock_group", groupId: "review-hold", locked: true });
}

async function review(head: ModelState, spec: BulkParameterReviewSpec, complete = true, applyPreview = false) {
  const script = defineScript({ kind: "layout", reads: { levels: true, kinds: complete ? ["wall", "element_type", "organization"] : ["wall"] }, parameters: {},
    run(ctx) {
      const report = building.bulkParameterReview(ctx, spec);
      ctx.report("Bulk field review", report);
      if (applyPreview && report.ok && report.command) ctx.edit(report.command);
    },
  });
  const result = await runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "bulk-test" });
  if (result.kind !== "edits" || !result.report?.length) throw new Error("Expected a bulk review report.");
  return { result, report: result.report[0]!.value as unknown as BulkParameterReview };
}

it("keeps mixed untouched values and emits one exact native edit for the eligible subset", async () => {
  const head = sample(), before = JSON.stringify(head);
  const spec = { ids, parameter: KEY, value: true, expected: { modelId: head.modelId, revision: head.revision } };
  const { result, report } = await review(head, spec);
  expect(result.steps).toBe(0);
  expect(report).toMatchObject({ ok: true, existing: "mixed", total: 5,
    rows: [{ id: "change", state: "eligible" }, { id: "same", state: "unchanged" },
      { id: "locked", state: "refused", reason: expect.stringMatching(/lock/i) }, { id: "L1", state: "incompatible" }, { id: "missing", state: "unavailable" }],
    command: { type: "set_element_values", elementIds: ["change"], values: { [KEY]: true } },
  });
  expect(JSON.stringify(head)).toEqual(before);
  const approved = await review(head, spec, true, true);
  expect(approved.result.steps).toBe(1);
  const next = apply(head, approved.result.batches[0]!);
  expect(next.elements.change).toMatchObject({ values: { [KEY]: true, [REMAINS]: true }, typeId: "T1" });
  for (const unchanged of ["same", "locked", "T1", "L1"]) expect(next.elements[unchanged]).toEqual(head.elements[unchanged]);
  expect(next.elements.same).toMatchObject({ values: { [REMAINS]: false } });
});

it("can clear one field without resetting type or mixed fields, and rejects incomplete or stale reviews", async () => {
  const head = sample();
  const { result, report } = await review(head, { ids: ["change", "same"], parameter: KEY, value: null }, true, true);
  expect(report).toMatchObject({ ok: true, existing: "mixed", command: { elementIds: ["change", "same"], values: { [KEY]: null } } });
  const changed = apply(head, result.batches[0]!);
  expect(changed.elements.change).toMatchObject({ typeId: "T1", values: { [REMAINS]: true } });
  expect(changed.elements.same).toMatchObject({ typeId: "T1", values: { [REMAINS]: false } });
  expect(changed.elements.change).not.toHaveProperty(["values", KEY]);
  expect(changed.elements.same).not.toHaveProperty(["values", KEY]);
  expect(changed.elements.T1).toEqual(head.elements.T1);
  expect((await review(head, { ids, parameter: KEY, value: units.mm(12) })).report).toMatchObject({ ok: true, command: null });
  expect((await review(head, { ids, parameter: KEY, value: true }, false)).report).toMatchObject({ ok: false, message: expect.stringMatching(/complete saved model|complete model/) });
  expect((await review(changed, { ids, parameter: KEY, value: true, expected: { modelId: head.modelId, revision: head.revision } })).report).toMatchObject({
    ok: false, message: expect.stringMatching(/revision changed/),
  });
});

it("keeps declared quantity kinds and registered choice constraints in the one native field", async () => {
  const head = sample();
  const u = "architecture.thermal_transmittance";
  const thermal = await review(head, { ids: ["same"], parameter: u, value: units.of("thermal_transmittance", 1.15, "W/m2.K") });
  expect(thermal.report).toMatchObject({ ok: true, command: { elementIds: ["same"], values: { [u]: 1.15 } } });
  expect((await review(head, { ids: ["same"], parameter: u, value: units.mm(1.15) })).report).toMatchObject({
    ok: true, rows: [{ state: "incompatible" }], command: null,
  });
  const functionKey = "architecture.wall_function";
  expect((await review(head, { ids: ["same"], parameter: functionKey, value: "WRONG_ENUM" })).report).toMatchObject({
    ok: true, rows: [{ state: "incompatible" }], command: null,
  });
});
