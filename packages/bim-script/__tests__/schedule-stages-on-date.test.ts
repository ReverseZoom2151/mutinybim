/**
 * @jest-environment node
 *
 * schedule.stages(ctx, { on }): each dated stage says what the schedule plans
 * for it that day, the same read the editor's Play 4D schedule uses. An
 * undated stage gets no plannedState, and a bad date is refused in plain words.
 *
 * Fails on main: `on` is ignored and no stage has a plannedState.
 */
import { DEFAULT_SETTINGS, asElementId, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, runScript, schedule, sliceModel, units, type ScriptContext } from "../src";

const EMPTY: ModelState = { modelId: "stages-on-date", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])];

async function report(read: (ctx: ScriptContext) => unknown) {
  const run = (ctx: ScriptContext) => {
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const wall = (id: string, y: number) =>
      building.wall(ctx, { id, level, from: { x: units.mm(0), y: units.mm(y) }, to: { x: units.mm(8000), y: units.mm(y) }, thickness: units.mm(200), height: units.mm(3000) });
    const shell = schedule.addStage(ctx, { id: "shell", name: "Shell walls", plannedStart: "2027-03-01", plannedFinish: "2027-04-15", elementIds: [wall("south", 0)] });
    schedule.addStage(ctx, { id: "enclosure", name: "Enclosure walls", plannedStart: "2027-04-15", plannedFinish: "2027-06-01",
      dependencies: [{ predecessorId: shell, type: "FS" }], elementIds: [wall("north", 6000)] });
    schedule.addStage(ctx, { id: "undated", name: "Fit-out" });
    ctx.report("Read", read(ctx));
  };
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run });
  const out = await runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:stages-on-date" });
  return out;
}

const states = (ctx: ScriptContext, on: string) => Object.fromEntries(schedule.stages(ctx, { on }).map((s) => [s.id, s.plannedState ?? null]));

it("says what the schedule plans for each dated stage on a date", async () => {
  const out = await report((ctx) => ({
    before: states(ctx, "2027-02-01"),
    during: states(ctx, "2027-03-10"),
    handover: states(ctx, "2027-04-15"),
    after: states(ctx, "2027-06-01"),
    plain: schedule.stages(ctx).map((s) => "plannedState" in s),
  }));
  if (out.kind !== "edits") throw new Error(`Expected layout output, got ${out.kind}.`);
  expect(out.report?.[0]?.value).toEqual({
    before: { shell: "not-started", enclosure: "not-started", undated: null },
    during: { shell: "in-progress", enclosure: "not-started", undated: null },
    handover: { shell: "complete", enclosure: "in-progress", undated: null },
    after: { shell: "complete", enclosure: "complete", undated: null },
    plain: [false, false, false],
  });
});

it("refuses a date that is not YYYY-MM-DD, saying how to write it", async () => {
  await expect(report((ctx) => schedule.stages(ctx, { on: "2027-02-30" }))).rejects.toThrow('"2027-02-30" is not a date. Write it as YYYY-MM-DD');
});


it("binds the plan and the recorded zero to the saved revision without assigning an observation date", async () => {
  const shell = asElementId("shell"), next = asElementId("next");
  const fixture: ModelState = { ...EMPTY, revision: asRevision(14), elements: {
    shell: { kind: "construction_stage", id: shell, version: 1, authoredRev: {}, stage: { name: "Shell", order: 1,
      plannedStart: "2027-03-01", plannedFinish: "2027-04-15", percentComplete: 0 } },
    next: { kind: "construction_stage", id: next, version: 1, authoredRev: {}, stage: { name: "Next", order: 2 } },
  } };
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
    ctx.report("review", schedule.playbackEvidence(ctx, "2027-06-01"));
  } });
  const out = await runScript(script, { slice: sliceModel(fixture, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:stage-proof" });
  expect(out.kind === "edits" ? out.report?.[0]?.value : null).toMatchObject({ status: "reviewed", snapshot: { modelId: fixture.modelId, revision: 14 },
    planned: { stages: [{ id: shell, state: "complete" }], undatedStageIds: [next] }, recorded: [
      { stageId: shell, value: { kind: "recorded", percent: 0, stageId: shell, modelId: fixture.modelId, revision: 14 } },
      { stageId: next, value: { kind: "not_recorded" } },
    ] });
  const partial = await runScript(script, { slice: sliceModel(fixture, { kinds: ["construction_stage"] }, [], FEATURES), values: {}, scriptHash: "sha256:stage-proof" });
  expect(partial.kind === "edits" ? partial.report?.[0]?.value : null).toEqual({ status: "unavailable", reason: "incomplete_read" });
  const changed = await report((ctx) => schedule.playbackEvidence(ctx, "2027-06-01"));
  expect(changed.kind === "edits" ? changed.report?.[0]?.value : null).toEqual({ status: "unavailable", reason: "staged_edits" });
});
