// SPDX-License-Identifier: Apache-2.0
//
// A provider's 0 to 1000 grid mapped onto the frame (#3512): the edges land on the first and last pixel, and a
// point off the grid is refused before any mapping.

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gateRefusalTraceStep } from "../screen-action-gate.ts";
import { GRID_0_TO_1000, mapGridPoint, type FramePoint, type GridPointResult } from "../screen-grid.ts";
import { TRACE_JSONL_FILENAME, TraceStoreWriter } from "../trace-store.ts";

function mapped(result: GridPointResult): FramePoint {
  if (!result.ok) throw new Error(result.detail);
  return result.point;
}

describe("mapGridPoint on a 0 to 1000 grid", () => {
  it.each([
    { width: 1920, height: 1080 },
    { width: 1919, height: 1079 },
    { width: 2, height: 3 },
    { width: 1, height: 1 },
  ])("maps 0 to the first pixel and 1000 to the last on a $width by $height frame", (frame) => {
    const last = { x: frame.width - 1, y: frame.height - 1 };
    expect(mapped(mapGridPoint({ grid: GRID_0_TO_1000, frame, x: 0, y: 0 }))).toEqual({ x: 0, y: 0 });
    expect(mapped(mapGridPoint({ grid: GRID_0_TO_1000, frame, x: 1000, y: 1000 }))).toEqual(last);
    expect(mapped(mapGridPoint({ grid: GRID_0_TO_1000, frame, x: 0, y: 1000 }))).toEqual({ x: 0, y: last.y });
  });

  it("maps the middle of the grid to the middle of the frame, odd and even", () => {
    expect(mapped(mapGridPoint({ grid: GRID_0_TO_1000, frame: { width: 1921, height: 1081 }, x: 500, y: 500 }))).toEqual({ x: 960, y: 540 });
    expect(mapped(mapGridPoint({ grid: GRID_0_TO_1000, frame: { width: 1920, height: 1080 }, x: 500, y: 500 }))).toEqual({ x: 960, y: 540 });
    expect(mapped(mapGridPoint({ grid: GRID_0_TO_1000, frame: { width: 1920, height: 1080 }, x: 999.9, y: 0.4 }))).toEqual({ x: 1919, y: 0 });
  });

  it("refuses 1001, -1 and values that are not finite numbers as point_out_of_frame, before any mapping", () => {
    const toView = jest.fn((pixel: FramePoint) => pixel);
    const frame = { width: 1920, height: 1080 };
    const offGrid: [unknown, unknown][] = [
      [1001, 500],
      [500, 1001],
      [-1, 500],
      [500, -1],
      [-0.001, 0],
      [1000.0001, 0],
      [Number.NaN, 500],
      [500, Number.POSITIVE_INFINITY],
      ["500", 500],
      [500, undefined],
      [null, 500],
      [{ valueOf: () => 500 }, 500],
    ];
    for (const [x, y] of offGrid) {
      expect([x, y, mapGridPoint({ grid: GRID_0_TO_1000, frame, x, y, toView })]).toEqual([
        x,
        y,
        { ok: false, decision: { outcome: "refuse", reason: "point_out_of_frame", ruleId: "grid.in_frame" }, detail: "the point must be two numbers from 0 to 1000" },
      ]);
    }
    expect(toView).not.toHaveBeenCalled();
  });

  it("maps a point in range through the view's transform", () => {
    const toView = jest.fn((pixel: FramePoint) => ({ x: pixel.x + 100, y: pixel.y + 40 }));
    expect(mapGridPoint({ grid: GRID_0_TO_1000, frame: { width: 800, height: 600 }, x: 1000, y: 0, toView })).toEqual({ ok: true, point: { x: 899, y: 40 } });
    expect(toView).toHaveBeenCalledWith({ x: 799, y: 0 });
  });

  it("throws on a grid or frame that is not ours to accept", () => {
    expect(() => mapGridPoint({ grid: { max: 0 }, frame: { width: 10, height: 10 }, x: 0, y: 0 })).toThrow(RangeError);
    expect(() => mapGridPoint({ grid: { max: 1000.5 }, frame: { width: 10, height: 10 }, x: 0, y: 0 })).toThrow(RangeError);
    expect(() => mapGridPoint({ grid: GRID_0_TO_1000, frame: { width: 0, height: 10 }, x: 0, y: 0 })).toThrow(RangeError);
    expect(() => mapGridPoint({ grid: GRID_0_TO_1000, frame: { width: 10, height: 10.5 }, x: 0, y: 0 })).toThrow(RangeError);
  });

  it("writes a refused point to the trace with its reason", () => {
    const result = mapGridPoint({ grid: GRID_0_TO_1000, frame: { width: 1920, height: 1080 }, x: 1001, y: 0 });
    if (result.ok) throw new Error("1001 should have been refused");
    const trace = new TraceStoreWriter({ traceDir: path.join(mkdtempSync(path.join(tmpdir(), "mutiny-trace-3512-")), "trace"), sessionId: "sess-3512" });
    trace.recordStep(gateRefusalTraceStep(result, { step: 1 }));
    const [, step] = readFileSync(path.join(trace.traceDir, TRACE_JSONL_FILENAME), "utf8").trim().split("\n");
    expect(JSON.parse(step!)).toMatchObject({ step: 1, result: "refused", refusalCode: "point_out_of_frame", ruleId: "grid.in_frame" });
  });
});
