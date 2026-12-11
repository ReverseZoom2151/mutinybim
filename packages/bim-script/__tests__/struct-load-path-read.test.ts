/**
 * @jest-environment node
 *
 * Mike's idea #79 (load-path results readable from a script): the Structural add-on's gravity load path is an
 * add-on read, `ctx.read("struct.load_path")`, so a script reads beam reactions, column and footing loads,
 * deflections and unsupported beam ends inside the chain instead of from a saved model outside it.
 *
 * Synthetic two-beam frame (no client data): two W16x26 beams span 20 ft on lines y = 0 and y = 14 ft, on four
 * W10x33 columns on 5 ft pad footings, carrying a 14 × 20 ft office floor deck that spans between them.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { structuralLoadPath, type LoadPathResult } from "@permitzip/bim-pack-structural";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, units, type ScriptOutput } from "../src";

const FEATURES = [ELEMENTS_CREATE_FEATURE, WALLS_TOP_CONSTRAINT_FEATURE];
const KINDS = ["level", "beam", "column", "slab", "component", "part"];

async function twoBeamFrame(): Promise<ModelState> {
  const empty: ModelState = { modelId: "two-beam-frame", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
      building.level(ctx, { id: "L2", name: "Level 2", elevation: units.ft(12) });
      const corners = [
        ["a", 0, 0],
        ["b", 20, 0],
        ["c", 0, 14],
        ["d", 20, 14],
      ] as const;
      for (const [k, x, y] of corners) {
        building.footing(ctx, { id: `f-${k}`, level: "L1", at: { x: units.ft(x), y: units.ft(y) }, width: units.ft(5), thickness: units.in(18), mark: `F-${k.toUpperCase()}` });
        building.column(ctx, { id: `c-${k}`, level: "L1", at: { x: units.ft(x), y: units.ft(y) }, topLevel: "L2", section: "W10x33", mark: `C-${k.toUpperCase()}` });
      }
      building.beam(ctx, { id: "b-1", level: "L2", from: { x: units.ft(0), y: units.ft(0) }, to: { x: units.ft(20), y: units.ft(0) }, section: "W16x26", elasticModulus: units.of("stress", 29000, "ksi"), mark: "B-1" });
      building.beam(ctx, { id: "b-2", level: "L2", from: { x: units.ft(0), y: units.ft(14) }, to: { x: units.ft(20), y: units.ft(14) }, section: "W16x26", elasticModulus: units.of("stress", 29000, "ksi"), mark: "B-2" });
      building.floor(ctx, {
        id: "deck",
        level: "L2",
        points: [
          { x: units.ft(0), y: units.ft(0) },
          { x: units.ft(20), y: units.ft(0) },
          { x: units.ft(20), y: units.ft(14) },
          { x: units.ft(0), y: units.ft(14) },
        ],
        thickness: units.in(6),
        classId: "struct.floor_deck",
        spanDirectionDeg: 90,
        occupancy: "office_space",
      });
    },
  });
  const out = await runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:two-beam-frame" });
  if (out.kind !== "edits") throw new Error(`the frame script returned ${out.kind}`);
  let model = empty;
  withUpgradePolicy(
    () => true,
    () => {
      for (const cmd of out.batches) {
        const res = executeCommand(model, cmd);
        if (!res.ok) throw new Error(`${cmd.type} failed: ${res.error.code}: ${res.error.message}`);
        model = { ...res.model, revision: (model.revision + 1) as Revision };
      }
    },
  );
  return model;
}

async function readLoadPath(model: ModelState, reads: Record<string, unknown>): Promise<ScriptOutput> {
  const script = defineScript({
    kind: "check",
    reads: reads as never,
    parameters: {},
    run(ctx) {
      ctx.report("load path", ctx.read("struct.load_path"));
    },
  });
  return (await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:load-path-read" })) as ScriptOutput;
}

const reported = (out: ScriptOutput): LoadPathResult | undefined =>
  ((out as { report?: { label: string; value: unknown }[] }).report ?? []).find((r) => r.label === "load path")?.value as LoadPathResult | undefined;

describe("struct.load_path: the load path read from a script (#79)", () => {
  let model: ModelState;
  beforeAll(async () => {
    installFirstPartyAddOns();
    model = await twoBeamFrame();
  });

  it("returns the beams' reactions and deflections and the column and footing loads, as the fields compute them", async () => {
    const out = await readLoadPath(model, { kinds: KINDS });
    expect(out.kind).not.toBe("error");
    const lp = reported(out);
    expect(lp).toBeDefined();
    expect(lp!.beams.map((b) => b.id).sort()).toEqual(["b-1", "b-2"]);
    for (const b of lp!.beams) {
      expect(b.startReaction.total).toBeGreaterThan(0);
      expect(b.endReaction.total).toBeCloseTo(b.startReaction.total, 6);
      expect(b.maxDeflection).toBeGreaterThan(0);
    }
    expect(lp!.columns).toHaveLength(4);
    expect(lp!.footings).toHaveLength(4);
    expect(lp!.unsupportedBeamEnds).toEqual([]);
    // The same numbers the host computes on the whole model (detached: the report is plain data).
    expect(JSON.parse(JSON.stringify(lp))).toEqual(JSON.parse(JSON.stringify(structuralLoadPath(model))));
  });

  it("refuses, in words, when the script's reads don't bring every kind the walk adds up", async () => {
    const out = await readLoadPath(model, { kinds: ["beam"], levels: true });
    expect(out.kind).toBe("error");
    const message = JSON.stringify(out);
    expect(message).toContain("struct.load_path");
    expect(message).toContain('"column\\"');
    expect(message).toContain("reads.kinds");
  });

  it("refuses an input it doesn't take", async () => {
    const script = defineScript({ kind: "check", reads: { kinds: KINDS } as never, parameters: {}, run(ctx) { ctx.read("struct.load_path", { beam: "b-1" }); } });
    const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:load-path-input" });
    expect(out.kind).toBe("error");
    expect(JSON.stringify(out)).toContain("takes no input");
  });
});
