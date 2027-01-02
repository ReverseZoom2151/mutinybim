/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * #5286 slice 1: documents.scorePlanRead from a script. It scores a read against an answer key, reads nothing from
 * the model and places nothing, refuses a misspelled option with the nearest one, and refuses a malformed key
 * naming the field.
 */
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, documents, runScript, sliceModel } from "../src";

const PIN = `sha256:${"5".repeat(64)}`;
const EMPTY: ModelState = { modelId: "score-plan-read-kit", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

const wall = (id: string, x1: number, y1: number, x2: number, y2: number) => ({ id, start: { x: x1, y: y1 }, end: { x: x2, y: y2 } });
const KEY = { walls: [wall("S", 0, 0, 5000, 0), wall("E", 5000, 0, 5000, 3000)], doors: [{ hinge: { x: 5000, y: 1000 }, strike: { x: 5000, y: 1900 }, wallIndex: 1 }] };

async function run(body: (ctx: Parameters<Parameters<typeof defineScript>[0]["run"]>[0]) => void) {
  const script = defineScript({ kind: "inspect", reads: { levels: true }, parameters: {}, run: (ctx) => body(ctx) });
  return runScript(script, { slice: sliceModel(EMPTY, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: PIN });
}

describe("documents.scorePlanRead", () => {
  it("scores a shifted read, states the alignment, and stages no edit", async () => {
    const read = { walls: [wall("W1", 60, 60, 5060, 60), wall("W2", 5060, 3060, 5060, 60)], doors: [{ id: "D1", hinge: { x: 5060, y: 1060 }, strike: { x: 5060, y: 1960 }, wallIndex: 1 }], windows: [] };
    const out = await run((ctx) => {
      ctx.report("plain", documents.scorePlanRead(ctx, read, KEY));
      ctx.report("aligned", documents.scorePlanRead(ctx, read, KEY, { align: { x: -60, y: -60 } }));
    });
    if (out.kind !== "edits") throw new Error(`expected a run, got ${out.kind}`);
    expect(out.batches).toEqual([]);
    const plain = out.report?.find((r) => r.label === "plain")?.value as ReturnType<typeof documents.scorePlanRead>;
    const aligned = out.report?.find((r) => r.label === "aligned")?.value as ReturnType<typeof documents.scorePlanRead>;
    expect(plain.alignment).toEqual({ method: "none", offsetMm: { x: 0, y: 0 } });
    expect(plain.walls).toMatchObject({ precision: 1, recall: 1, maxEndpointErrorMm: 84.9 });
    expect(plain.doors.matches).toEqual([{ readId: "D1", keyId: "D1", positionErrorMm: 84.9, hostChecked: true }]);
    expect(aligned.alignment).toEqual({ method: "given", offsetMm: { x: -60, y: -60 } });
    expect(aligned.walls.maxEndpointErrorMm).toBe(0);
  });

  it("refuses a misspelled option and a malformed key, naming them", async () => {
    await expect(run((ctx) => { documents.scorePlanRead(ctx, KEY, KEY, { wallTolerance: 100 } as never); }))
      .rejects.toThrow(/Unknown documents\.scorePlanRead option "wallTolerance" \(did you mean "wallToleranceMm"\?\)/);
    await expect(run((ctx) => { documents.scorePlanRead(ctx, KEY, { walls: [{ start: { x: 0, y: 0 } }] }); }))
      .rejects.toThrow(/^documents\.scorePlanRead: answerKey\.walls\[0\]\.end: /);
  });
});
