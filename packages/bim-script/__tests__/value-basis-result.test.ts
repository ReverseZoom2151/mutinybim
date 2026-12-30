/** @jest-environment node */
import { DEFAULT_SETTINGS, asElementId, asRevision, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, type ScriptContext } from "../src";

const FEATURES = ["elements:core", "values:basis"];
const base = { version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "Z1", discipline: "architecture" as const } };
const MODEL: ModelState = {
  modelId: "value-basis-result", revision: asRevision(2), connections: [], settings: DEFAULT_SETTINGS,
  elements: Object.fromEntries(([
    { id: asElementId("lvl-1"), version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 },
    { ...base, id: asElementId("w1"), kind: "wall", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 }, thickness: 200, height: 3000, wallType: "Exterior" },
    { ...base, id: asElementId("w2"), kind: "wall", start: { x: 6000, y: 0 }, end: { x: 6000, y: 4000 }, thickness: 200, height: 2800, wallType: "Exterior" },
  ] as BimElement[]).map((e) => [e.id, e])),
};

async function run(body: (ctx: ScriptContext) => void, features = FEATURES) {
  const script = defineScript({ kind: "layout", reads: { kinds: ["wall", "level"] }, parameters: {}, run: body });
  return runScript(script, { slice: sliceModel(MODEL, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:value-basis-result" });
}
const reported = (out: Awaited<ReturnType<typeof run>>, label: string) => out.report?.find((r) => r.label === label)?.value;

it("carries a placeholder through a result that uses another result, and names it once", async () => {
  const out = await run((ctx) => {
    building.setValueBasis(ctx, { elementId: "w1", key: "height", basis: { maturity: "measured", source: { kind: "survey", ref: "Site visit" } } });
    building.setValueBasis(ctx, { elementId: "w2", basis: { maturity: "assumed", source: { kind: "person", ref: "Placeholder wall" } } });
    const low = building.valueBasisResult(ctx, [{ elementId: "w1", key: "height" }, { elementId: "w2", key: "height" }], ([a, b]) => Math.min(Number(a), Number(b)));
    const clear = building.valueBasisResult(ctx, [low, low, { elementId: "w1", key: "thickness" }], ([h, , t]) => Number(h) - Number(t));
    ctx.report("low", { value: low.value, weakest: low.weakest, summary: low.summary });
    ctx.report("clear", { value: clear.value, weakest: clear.weakest, placeholders: clear.placeholders.map((p) => p.elementId), notRecorded: clear.notRecorded.map((p) => p.key), summary: clear.summary });
  });
  expect(reported(out, "low")).toEqual({ value: 2800, weakest: "assumed", summary: "Weakest: Assumed. Depends on a placeholder: wall w2 height." });
  expect(reported(out, "clear")).toEqual({
    value: 2600, weakest: "assumed", placeholders: ["w2"], notRecorded: ["thickness"],
    summary: "Weakest: Assumed. Depends on a placeholder: wall w2 height. Not recorded: wall w1 thickness.",
  });
  if (out.kind !== "edits") throw new Error("expected edits");
  expect(out.batches.flatMap((b) => b.commands.map((c) => c.type))).toEqual(["set_element_basis", "set_element_basis"]);
});

it("refuses a result whose input changed after it was read, a key the record doesn't store, and an older server", async () => {
  await expect(run((ctx) => {
    const first = building.valueBasisResult(ctx, [{ elementId: "w1", key: "height" }], ([h]) => h);
    building.setValueBasis(ctx, { elementId: "w1", key: "height", basis: { maturity: "measured" } });
    building.valueBasisResult(ctx, [first], ([h]) => h);
  })).rejects.toThrow(/changed after an earlier result read it/);
  await expect(run((ctx) => { building.valueBasisResult(ctx, [{ elementId: "w1", key: "hieght" }], ([h]) => h); })).rejects.toThrow(/stores no value "hieght"/);
  await expect(run((ctx) => { building.setValueBasis(ctx, { elementId: "w1", key: "height", basis: { maturity: "measured" } }); }, ["elements:core"])).rejects.toThrow(/older version/);
});

it("keeps a calculation from changing the live wall or the next result's basis", async () => {
  const out = await run((ctx) => {
    building.setValueBasis(ctx, { elementId: "w1", basis: { maturity: "assumed" } });
    const first = building.valueBasisResult(ctx, [{ elementId: "w1" }], ([wall]) => {
      Reflect.set(wall as object, "height", 20);
      return 1;
    });
    Reflect.set(first.inputs[0]?.basis as object, "maturity", "measured");
    const next = building.valueBasisResult(ctx, [first, { elementId: "w1", key: "height" }], ([, h]) => h);
    ctx.report("wall", { height: next.value, weakest: next.weakest });
  });
  expect(reported(out, "wall")).toEqual({ height: 3000, weakest: "assumed" });
});
