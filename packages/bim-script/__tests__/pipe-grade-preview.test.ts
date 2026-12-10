/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { measureIn } from "@permitzip/bim-units";
import { building, checkScriptOutput, defineScript, plumbing, routes, runScript, sliceModel, units, type PipeGradePreview, type PipeGradePreviewSpec, type PipeGradeChainEvidence, type PipeGradeChainSpec, type ScriptDefinition } from "../src";

const features = serverProtocol().features;
const exec = (model: ModelState, script: ScriptDefinition) => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "grade-fixture" });
let model: ModelState;
let segmentId: string;
const grade = units.of("slope", 0.25, "in/ft");

beforeAll(async () => {
  const empty: ModelState = { modelId: "pipe-grade", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({ kind: "route", reads: { levels: true }, parameters: {}, run(ctx) {
    const level = building.level(ctx, { id: "level", name: "Level", elevation: units.m(2) });
    const pipe = routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(units.in(1), "copper"), system: { id: "cold", kind: "domestic_cold_water", name: "Sample cold water" },
      height: units.ft(5), points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(10), y: units.ft(0) }],
    });
    segmentId = pipe.segment(1);
  } });
  const built = checkScriptOutput(empty, await exec(empty, script), { features, pictures: false, onAfterEdits(next) { model = next; } });
  if (!built.ok || !model || !segmentId) throw new Error("The pipe grade fixture did not build.");
});

async function preview(head: ModelState, patch: Partial<PipeGradePreviewSpec> = {}, ids = Object.keys(head.elements)) {
  const script = defineScript({ kind: "route", reads: { ids }, parameters: {}, run(ctx) {
    ctx.report("Grade preview", plumbing.previewPipeGrade(ctx, { segmentId, slope: grade, fallToward: "end", fixedEnd: "end", ...patch }));
  } });
  const output = await exec(head, script);
  if (output.kind !== "edits") throw new Error("Expected a preview and report.");
  const report = output.report?.[0]?.value as PipeGradePreview | undefined;
  if (!report) throw new Error("The grade result was not reported.");
  return { output, report };
}

it("keeps the explicit downstream end and reports model inverts, signed fall, and slope without writing", async () => {
  const { output, report } = await preview(model);
  expect(report.status).toBe("previewed");
  expect(output.batches).toEqual([]);
  if (report.status !== "previewed") return;
  expect(report.invertSource).toBe("listed_bore");
  expect(report.before.invert?.end).toEqual(report.after.invert?.end);
  expect(measureIn(report.after.centreline.end, "mm")).toBeCloseTo(3524);
  expect(measureIn(report.after.fall, "mm")).toBeCloseTo(63.5);
  expect(measureIn(report.after.slope, "in/ft")).toBeCloseTo(0.25);
  expect(report.changedIds).toEqual([segmentId]);
});

it("stages exactly the checked native command if requested, with the opposite flow and fixed end", async () => {
  const { output, report } = await preview(model, { fallToward: "start", fixedEnd: "end", stage: true });
  expect(report.status).toBe("staged");
  expect(output.batches[0]?.commands).toEqual([{ type: "set_slope", segmentId, inPerFt: 0.25, flow: "toward_start", keep: "upstream" }]);
  let edited: ModelState | undefined;
  expect(checkScriptOutput(model, output, { features, pictures: false, onAfterEdits(next) { edited = next; } }).ok).toBe(true);
  const original = model.elements[segmentId];
  const actual = edited?.elements[segmentId];
  if (original?.kind !== "run_segment" || actual?.kind !== "run_segment") throw new Error("Expected the approved pipe.");
  expect(actual.end).toEqual(original.end);
  expect(original.start.z - actual.start.z).toBeCloseTo(63.5);
  expect(edited?.connections).toEqual(model.connections);
});

it("withholds missing level evidence and a native slope refusal, even when asked to stage", async () => {
  const segment = model.elements[segmentId];
  if (segment?.kind !== "run_segment") throw new Error("Expected the fixture pipe.");
  // An ID slice normally brings the pipe's level along. Contrast that with a source that truly has no level record.
  const noLevel = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id]) => id !== segment.levelId)) };
  const missing = await preview(noLevel, { stage: true }, [segmentId]);
  expect(missing.report.status).toBe("not_checked");
  expect(missing.output.batches).toEqual([]);
  const system = model.elements[segment.systemId];
  if (system?.kind !== "mep_system") throw new Error("Expected the fixture system.");
  const drain: ModelState = { ...model, elements: { ...model.elements, [system.id]: { ...system, systemKind: "sanitary" } } };
  const refused = await preview(drain, { slope: units.of("slope", 0.01, "in/ft"), stage: true });
  expect(refused.report).toMatchObject({ status: "refused", reason: expect.stringMatching(/flatter than/) });
  expect(refused.output.batches).toEqual([]);
  const unchanged = await preview(model, { slope: units.of("slope", 0, "in/ft"), stage: true });
  expect(unchanged.report).toMatchObject({ status: "refused", reason: expect.stringMatching(/already slopes/) });
  expect(unchanged.output.batches).toEqual([]);
});


async function makeChain(turned: boolean) {
  let ids: readonly string[] = [];
  let head: ModelState | undefined;
  const seed = defineScript({ kind: "route", reads: { levels: true }, parameters: {}, run(ctx) {
    const level = building.level(ctx, { id: "base", name: "Base", elevation: units.m(2) });
    const leg = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(units.in(1), "copper"),
      system: { id: "water", kind: "domestic_cold_water", name: "Synthetic water" }, height: units.ft(5),
      points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(10), y: units.ft(0) },
        ...(turned ? [{ x: units.ft(10), y: units.ft(10) }] : [])] });
    if (turned) ids = [leg.segment(1), leg.segment(2)];
    else {
      ctx.edit({ type: "split_run", idPrefix: "cut", segmentId: leg.segment(1), atMm: 1524 });
      ids = [leg.segment(1), "cut-s1"];
    }
    building.level(ctx, { id: "unrelated", name: "Unrelated", elevation: units.m(8) });
  } });
  const empty: ModelState = { modelId: "grade-chain", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const accepted = checkScriptOutput(empty, await exec(empty, seed), { features, pictures: false, onAfterEdits(next) { head = next; } });
  if (!accepted.ok || !head || ids.length !== 2) throw new Error("Missing native split/turn fixture.");
  return { head, ids };
}

async function chain(head: ModelState, ids: readonly string[], patch: Partial<PipeGradeChainSpec> = {}, partial = false) {
  const script = defineScript({ kind: "route", reads: { ids: partial ? [...ids] : Object.keys(head.elements) }, parameters: {}, run(ctx) {
    ctx.report("Grade chain", plumbing.previewPipeGradeChain(ctx, { segmentIds: ids, fixedEnd: "start", fall: "away_from_fixed", slope: grade, ...patch }));
  } });
  const output = await exec(head, script);
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  return { output, report: output.report?.[0]?.value as PipeGradeChainEvidence };
}

it.each([false, true])("applies a verified fixed-invert grade across two legs (turned=%s)", async (turned) => {
  const { head, ids } = await makeChain(turned);
  const old = JSON.stringify(head);
  const previewed = await chain(head, ids);
  expect(previewed.report).toMatchObject({ status: "previewed", legs: expect.any(Array) });
  expect(previewed.output.batches).toEqual([]);
  const staged = await chain(head, ids, { stage: true });
  expect(staged.report).toMatchObject({ status: "staged", legs: expect.any(Array) });
  if (staged.report.status !== "staged") throw new Error(JSON.stringify(staged.report));
  expect(staged.report.legs).toHaveLength(2);
  expect(staged.report.fixedInvert).toEqual(staged.report.legs[0]?.after.invert?.start);
  expect(staged.report.fixedInvert).toEqual(staged.report.legs[0]?.before.invert?.start);
  for (const leg of staged.report.legs) expect(measureIn(leg.after.slope, "in/ft")).toBeCloseTo(0.25, 4);
  let after: ModelState | undefined;
  const checked = checkScriptOutput(head, staged.output, { features, pictures: false, onAfterEdits(next) { after = next; } });
  expect(checked.ok).toBe(true);
  if (!after) throw new Error("Expected resulting model.");
  const saved = after.elements[ids[0]!], oldRun = head.elements[ids[0]!];
  if (saved?.kind !== "run_segment" || oldRun?.kind !== "run_segment") throw new Error("Missing native leg.");
  expect(saved.start).toEqual(oldRun.start);
  expect(after.elements.unrelated).toEqual(head.elements.unrelated);
  expect(after.connections).toEqual(head.connections);
  expect(JSON.stringify(head)).toBe(old);
});

it("refuses an unsafe or unresolved chain without staging any of its earlier legs", async () => {
  const { head, ids } = await makeChain(false);
  const unselected = await chain(head, [...ids].reverse(), { stage: true });
  expect(unselected.report).toMatchObject({ status: "refused" });
  expect(unselected.output.batches).toEqual([]);
  const partial = await chain(head, ids, { stage: true }, true);
  expect(partial.report).toMatchObject({ status: "not_checked", reason: expect.stringMatching(/complete native/) });
  expect(partial.output.batches).toEqual([]);
  const tooSteep = await chain(head, ids, { stage: true, slope: units.of("slope", 24, "in/ft") });
  expect(tooSteep.report).toMatchObject({ status: "refused" });
  expect(tooSteep.output.batches).toEqual([]);
  const last = head.elements[ids[1]!];
  if (last?.kind !== "run_segment") throw new Error("Missing last leg.");
  const attached: ModelState = { ...head, elements: { ...head.elements, [last.id]: { ...last, links: { ...last.links,
    end: { elementId: last.id, port: "start" } } } } };
  const anchored = await chain(attached, ids, { stage: true });
  expect(anchored.report).toMatchObject({ status: "refused", reason: expect.stringMatching(/attached beyond/) });
  expect(anchored.output.batches).toEqual([]);
});
