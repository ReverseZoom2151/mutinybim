// SPDX-License-Identifier: Apache-2.0
import type { PolicyDecision } from "./policy-replay";

/**
 * A provider's coordinate grid, checked before a point reaches the screen
 * (permitzip/mutinybim#3512, provider translation step 4).
 *
 * Some providers' built-in computer-use tools send points on their own grid, often 0 to 1000 on each axis, scaled
 * to the screen. Models have been seen sending values far outside it after many turns. This module is provider
 * neutral: the adapter states the grid, and a point outside it is refused as `point_out_of_frame` before any
 * mapping. A point in range maps to a frame pixel, 0 to the first pixel and the grid's maximum to the last, then
 * through the view's transform when one is given.
 *
 * The grid and the frame are ours (adapter settings and the driver's frame), so a bad one throws. The point is the
 * model's, so a bad one is refused and never thrown. A refusal has the gate's shape, so `gateRefusalTraceStep` in
 * `screen-action-gate.ts` writes it to the trace like any other refusal.
 *
 * Pure and offline. The per-provider translation tables that state each grid are a later slice.
 */

export interface ScreenGrid {
  /** The largest value on each axis. The grid runs from 0 to `max`, both included. */
  readonly max: number;
}

/** The common 0 to 1000 grid. */
export const GRID_0_TO_1000: ScreenGrid = Object.freeze({ max: 1000 });

/** The frame in pixels, as the driver reports it. */
export interface FrameSize {
  readonly width: number;
  readonly height: number;
}

export interface FramePoint {
  readonly x: number;
  readonly y: number;
}

export interface GridRefusal {
  readonly ok: false;
  readonly decision: PolicyDecision & { readonly outcome: "refuse"; readonly reason: "point_out_of_frame" };
  readonly detail: string;
}

export type GridPointResult = { readonly ok: true; readonly point: FramePoint } | GridRefusal;

function isPositiveWhole(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function outOfFrame(detail: string): GridRefusal {
  return { ok: false, decision: { outcome: "refuse", reason: "point_out_of_frame", ruleId: "grid.in_frame" }, detail };
}

function onGrid(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
}

function toPixel(value: number, max: number, size: number): number {
  return Math.min(size - 1, Math.max(0, Math.round((value * (size - 1)) / max)));
}

/**
 * Maps one point on `grid` to a pixel of `frame`, or refuses it. `x` and `y` are the model's values, unchecked.
 * `toView` runs only on a point that passed the check.
 */
export function mapGridPoint(input: {
  readonly grid: ScreenGrid;
  readonly frame: FrameSize;
  readonly x: unknown;
  readonly y: unknown;
  readonly toView?: ((pixel: FramePoint) => FramePoint) | undefined;
}): GridPointResult {
  const { grid, frame, x, y, toView } = input;
  if (!isPositiveWhole(grid.max)) throw new RangeError("the grid's maximum must be a positive whole number");
  if (!isPositiveWhole(frame.width) || !isPositiveWhole(frame.height)) {
    throw new RangeError("the frame's width and height must be positive whole numbers of pixels");
  }
  if (!onGrid(x, grid.max) || !onGrid(y, grid.max)) {
    return outOfFrame(`the point must be two numbers from 0 to ${grid.max}`);
  }
  const pixel: FramePoint = { x: toPixel(x, grid.max, frame.width), y: toPixel(y, grid.max, frame.height) };
  return { ok: true, point: toView ? toView(pixel) : pixel };
}
