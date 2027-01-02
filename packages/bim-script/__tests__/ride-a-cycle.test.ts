// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * RECORD_CYCLE=1 npx jest packages/bim-script/__tests__/ride-a-cycle.test.ts
 */
import { join } from "node:path";
import { showcaseVehicleType } from "@permitzip/bim-first-party/seed";
import { driveFollowers, driveOf, driveSeat, partPoser, partTypeIssues, stepDriveFollowers } from "@permitzip/bim-kernel";
import ride from "../examples/ride-a-cycle";
import { madeBy, must, plain, record, writeRecording } from "./support/record-part";

it("builds a bicycle with steering, rolling wheels and pedals", async () => {
  const [bike] = await madeBy(ride, ["example.cycle"]);
  const definition = must(bike, "bicycle");
  if (process.env.RECORD_CYCLE === "1") {
    writeRecording(join(__dirname, "../../bim-first-party/src/seed/showcase-cycle.recorded.ts"), '// Recorded from ride-a-cycle by packages/bim-script/__tests__/ride-a-cycle.test.ts. Do not edit by hand.\nimport type { RecordedPart } from "@permitzip/bim-pack-architecture";', "RECORDED_CYCLE", { cycle: definition });
  } else {
    expect(plain(record(showcaseVehicleType("cycle")))).toEqual(plain(record(definition)));
  }
  expect(partTypeIssues(definition)).toEqual([]);
  const drive = must(driveOf(definition), "cycle drive");
  expect(drive).toMatchObject({ cycle: true, rolled: "rolled", steered: "steer", forwardDeg: 0 });
  const pose = must(partPoser(definition), "bicycle pose");
  const followers = must(driveFollowers(definition, drive), "wheels, crank and handlebars");
  const values = stepDriveFollowers(drive, followers, {}, { rolledMm: Math.PI * 150, seconds: 1, steer: 1 });
  const bodies = must(pose(must(values, "rolling values")), "quarter turn");
  const point = (seatBody: string, x: number, y: number, z: number) =>
    driveSeat({ ...drive, seatBody, seat: { x, y, z } }, bodies);
  // The forward point on each wheel reaches the ground, including the steered wheel.
  expect(point("rear", -200, 0, 300).z).toBeCloseTo(0, 2);
  expect(point("front", 800, 0, 300).z).toBeCloseTo(0, 2);
  expect(point("fork", 440, 228, 1010).x).toBeLessThan(400);
  // The pedals have turned the same quarter as the wheels, in the rider's cadence.
  expect(point("crank", 130, -120, 310).z).toBeCloseTo(160, 2);
}, 120_000);
