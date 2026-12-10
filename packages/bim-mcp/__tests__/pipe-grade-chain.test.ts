/** @jest-environment node */
import { resolve } from "node:path";
import { runExample, runScriptThroughCoreTools } from "../src/examples";

const repoRoot = resolve(__dirname, "../../..");
const seed = `import { building, defineScript, routes, units } from "@permitzip/bim-script";
export default defineScript({ kind: "route", reads: { levels: true }, parameters: {}, run(ctx) {
  const level = building.level(ctx, { name: "Level 1", elevation: units.m(2) });
  const leg = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(units.in(1), "copper"),
    system: { id: "water", kind: "domestic_cold_water", name: "Synthetic water" }, height: units.ft(5),
    points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(10), y: units.ft(0) }] });
  ctx.edit({ type: "split_run", idPrefix: "cut", segmentId: leg.segment(1), atMm: 1524 });
  building.level(ctx, { id: "unrelated", name: "Unrelated", elevation: units.m(8) });
} });`;

it("keeps the fixed point and applies the complete checked grade chain as one saved revision", async () => {
  const { model } = await runExample(seed, { repoRoot, modelId: "approved-grade-chain" });
  const first = Object.values(model.elements).find((row) => row.kind === "run_segment" && row.id !== "cut-s1");
  const second = model.elements["cut-s1"];
  if (first?.kind !== "run_segment" || second?.kind !== "run_segment") throw new Error("Missing seed chain.");
  const script = `import { defineScript, plumbing, units } from "@permitzip/bim-script";
export default defineScript({ kind: "route", reads: { ids: ${JSON.stringify(Object.keys(model.elements))} }, parameters: {}, run(ctx) {
  ctx.label("Regrade the checked pipe chain");
  ctx.report("Grade chain", plumbing.previewPipeGradeChain(ctx, { segmentIds: ${JSON.stringify([first.id, second.id])},
    fixedEnd: "start", fall: "away_from_fixed", slope: units.of("slope", 0.25, "in/ft"), stage: true }));
} });`;
  const dry = await runScriptThroughCoreTools(model, script, { repoRoot, apply: false });
  expect(dry.preview).toMatchObject({ status: "previewed", report: [{ value: { status: "staged" } }] });
  expect(dry.model).toEqual(model);
  const applied = await runScriptThroughCoreTools(model, script, { repoRoot, apply: true });
  expect(applied.applied).toMatchObject({ status: "saved" });
  expect(applied.model.revision).toBe(model.revision + 1);
  const a = applied.model.elements[first.id], b = applied.model.elements[second.id];
  if (a?.kind !== "run_segment" || b?.kind !== "run_segment") throw new Error("Missing saved legs.");
  expect(a.start).toEqual(first.start);
  expect(a.end).toEqual(b.start);
  expect(a.start.z - b.end.z).toBeCloseTo(63.5, 6);
  expect(a.links).toEqual(first.links);
  expect(b.links).toEqual(second.links);
  expect(applied.model.elements.unrelated).toEqual(model.elements.unrelated);
  expect(applied.model.connections).toEqual(model.connections);
}, 120_000);
