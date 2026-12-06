// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { validateOperationWindows, snapshotDigest, type OperationWindow } from "../operations-snapshot/scenario.mjs";

type ReferenceClock = { readonly kind: "local_standard_time"; readonly utcOffsetMinutes: number };
type NativeDoor = { readonly id: string; readonly operation: string; readonly widthMm: number; readonly heightMm: number };

export interface MotionInput {
  readonly clock: ReferenceClock;
  readonly openingId: string;
  readonly virtualLimitMm: number;
  readonly modeledMarginMm: number;
  readonly knots: readonly { readonly second: number; readonly modeledOpeningHeightMm: number }[];
}

export function reviewOpeningMotion(door: NativeDoor, input: MotionInput, operator: { readonly clock: ReferenceClock; readonly windows: readonly OperationWindow[] }) {
  assert.deepEqual(input.clock, operator.clock, "Motion and operator clocks differ");
  assert.equal(input.clock.kind, "local_standard_time", "Use the declared reference-day clock");
  assert.ok(Number.isInteger(input.clock.utcOffsetMinutes) && input.clock.utcOffsetMinutes >= -720 && input.clock.utcOffsetMinutes <= 840);
  assert.equal(input.openingId, door.id, "Motion input names another opening");
  assert.equal(door.operation, "ROLLINGUP", "Only native ROLLINGUP openings have this geometric worksheet");
  assert.ok(Number.isFinite(door.widthMm) && door.widthMm > 0 && Number.isFinite(door.heightMm) && door.heightMm > 0, "Invalid native opening dimensions");
  assert.ok(Number.isFinite(input.virtualLimitMm) && input.virtualLimitMm > 0 && input.virtualLimitMm <= door.heightMm,
    "The declared virtual limit must be inside the native opening");
  assert.ok(Number.isFinite(input.modeledMarginMm) && input.modeledMarginMm >= 0 && input.modeledMarginMm < input.virtualLimitMm,
    "Invalid modeled margin for the virtual limit");
  assert.ok(input.knots.length >= 2 && input.knots.length <= 60, "Expected 2–60 motion knots");
  let previousSecond = -1;
  for (const { second, modeledOpeningHeightMm } of input.knots) {
    assert.ok(Number.isInteger(second) && second > previousSecond && second <= 86_400, "Motion knots must increase within the reference day");
    assert.ok(Number.isFinite(modeledOpeningHeightMm) && modeledOpeningHeightMm >= 0 && modeledOpeningHeightMm <= door.heightMm,
      "Motion passes the native gross opening envelope");
    previousSecond = second;
  }
  assert.ok(input.knots[0]!.modeledOpeningHeightMm === 0 && input.knots.at(-1)!.modeledOpeningHeightMm === 0,
    "Motion outside the supplied horizon is only defined for a closed endpoint");
  validateOperationWindows(operator.windows);

  const peakMm = Math.max(...input.knots.map((kn) => kn.modeledOpeningHeightMm));
  const remainingModeledMarginMm = input.virtualLimitMm - input.modeledMarginMm - peakMm;
  const blockedIntervals: { fromSecond: number; toSecond: number }[] = [];
  for (const window of operator.windows) {
    if (window.mode === "normal") continue;
    for (let i = 0; i + 1 < input.knots.length; i++) {
      const first = input.knots[i]!, next = input.knots[i + 1]!;
      const fromSecond = Math.max(first.second, window.fromMinute * 60);
      const toSecond = Math.min(next.second, window.toMinute * 60);
      if (fromSecond < toSecond && (first.modeledOpeningHeightMm > 0 || next.modeledOpeningHeightMm > 0)) {
        blockedIntervals.push({ fromSecond, toSecond });
      }
    }
  }
  const motionAccepted = remainingModeledMarginMm >= 0 && blockedIntervals.length === 0;
  const grossArea = (heightMm: number) => door.widthMm * heightMm / 1_000_000;
  return {
    motionDigest: snapshotDigest(input),
    operatorDigest: snapshotDigest(operator),
    openingId: door.id,
    clock: input.clock,
    motionStatus: motionAccepted ? "inside_declared_model" : "withheld_outside_declared_model",
    remainingModeledMarginMm,
    blockedIntervals,
    grossApertureGeometry: motionAccepted ? input.knots.map((knot) => ({
      second: knot.second,
      modeledOpeningHeightMm: knot.modeledOpeningHeightMm,
      grossApertureM2: grossArea(knot.modeledOpeningHeightMm),
    })) : null,
    energyInputStatus: motionAccepted ? "withheld_no_dynamic_aperture_adapter" : "withheld_motion_unresolved",
    measuredSiteTolerance: false,
    liveControl: false,
  } as const;
}
