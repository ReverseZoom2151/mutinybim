// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha512, snapshotDigest } from "../operations-snapshot/scenario.mjs";
import { reviewPhaseAperture, type FixtureRow, type Phase } from "./review.mjs";
import type { MotionInput, reviewOpeningMotion } from "../operations-motion/motion.mjs";

type OldMotionReceipt = {
  readonly modelId: string; readonly revision: number; readonly modelPin: string;
  readonly accepted: ReturnType<typeof reviewOpeningMotion>;
  readonly originalInputs: readonly MotionInput[];
  readonly fixedEpJsonDigest: string;
  readonly nativeDoorReachedStaticExport: boolean;
  readonly transientMotionEncoded: boolean;
  readonly solverRan: boolean;
};
type ReferenceFixture = {
  readonly kind: string; readonly openingId: string; readonly modelPin: string; readonly motionPin: string;
  readonly clock: MotionInput["clock"]; readonly rows: readonly FixtureRow[];
};

const [source, expectedPin, destination] = process.argv.slice(2);
if (!source || !expectedPin || !destination) throw new Error("Usage: verify.mts PINNED_OPS02_DIR RETAINED_REPORT_SHA512 NEW_OUTPUT_DIR");
const original = readFileSync(join(source, "report.json"));
assert.match(expectedPin, /^sha512:[a-f0-9]{128}$/);
assert.equal(sha512(original), expectedPin, "The retained motion report changed");
const motion = JSON.parse(original.toString("utf8")) as OldMotionReceipt;
assert.ok(motion.nativeDoorReachedStaticExport && !motion.transientMotionEncoded && !motion.solverRan);
assert.equal(motion.accepted.energyInputStatus, "withheld_no_dynamic_aperture_adapter");
assert.equal(motion.accepted.motionDigest, snapshotDigest(motion.originalInputs[0]), "Motion payload does not match its pin");
const deckBytes = readFileSync(join(source, "static.epJSON"));
assert.equal(`sha256:${createHash("sha256").update(deckBytes).digest("hex")}`, motion.fixedEpJsonDigest, "The retained static epJSON changed");
const deck = JSON.parse(deckBytes.toString("utf8")) as Record<string, unknown>;
assert.ok(!Object.keys(deck).some((kind) => kind.startsWith("AirflowNetwork:")));

const rawFixture = readFileSync(new URL("./mock-reference.json", import.meta.url));
const fixture = JSON.parse(rawFixture.toString("utf8")) as ReferenceFixture;
assert.equal(fixture.kind, "synthetic_mock_aperture_reference");
assert.equal(fixture.openingId, motion.accepted.openingId);
assert.equal(fixture.modelPin, motion.modelPin);
assert.equal(fixture.motionPin, motion.accepted.motionDigest);
assert.deepEqual(fixture.clock, motion.accepted.clock);
const phases = [
  { id: "departure", fromSecond: 28_800, toSecond: 28_860 },
  { id: "return", fromSecond: 28_980, toSecond: 29_010 },
  { id: "recovery", fromSecond: 29_010, toSecond: 29_040 },
] as const satisfies readonly Phase[];
const factors = [0.5, 0.75];
const actual = reviewPhaseAperture(phases, motion.accepted.grossApertureGeometry, fixture.rows, factors);
assert.deepEqual(actual.map((row) => row.calculated.value), [162, 121.5, 40.5]);
assert.deepEqual(actual.map((row) => row.imported.value), [162, 121.5, null]);
assert.deepEqual(actual.map((row) => row.geometricDeltaToFixtureM2Seconds), [0, 0, null]);
assert.deepEqual(actual.at(-1)?.sensitivity.map((row) => row.value), [20.25, 30.375]);
assert.ok(actual.every((row) => row.energy.value === null));

const closed = reviewPhaseAperture(phases, [{ second: 28_800, grossApertureM2: 0 }, { second: 29_040, grossApertureM2: 0 }], [], factors);
assert.deepEqual(closed.map((row) => row.calculated.value), [0, 0, 0]);
const rejectedMotion = reviewPhaseAperture(phases, null, [], factors);
assert.ok(rejectedMotion.every((row) => row.calculated.value === null && row.energy.value === null));
const outsidePhase = reviewPhaseAperture([{ id: "recovery", fromSecond: 29_040, toSecond: 29_100 }], motion.accepted.grossApertureGeometry, [], factors);
assert.equal(outsidePhase[0]?.calculated.value, null);
assert.throws(() => reviewPhaseAperture(phases, null, [{ ...fixture.rows[0]!, toSecond: 28_861 }], factors), /interval does not match/);
assert.throws(() => reviewPhaseAperture(phases, null, [fixture.rows[0]!, fixture.rows[0]!], factors), /duplicate imported/);
const wrongUnits = [{ ...fixture.rows[0]!, unit: "Wh" }] as unknown as readonly FixtureRow[];
assert.throws(() => reviewPhaseAperture(phases, null, wrongUnits, factors), /quantity or unit does not match/);

const report = {
  modelId: motion.modelId, revision: motion.revision, modelPin: motion.modelPin,
  retainedMotionReportPin: expectedPin, acceptedMotionPin: motion.accepted.motionDigest, staticEpJsonDigest: motion.fixedEpJsonDigest,
  importedMockReferencePin: sha512(rawFixture), clock: motion.accepted.clock, phases: actual,
  airflow: { status: "absent", model: null }, transientEnergyPlusInput: "not_prepared", externalSolveRan: false,
  controlsPassed: 6,
};
mkdirSync(destination);
writeFileSync(join(destination, "phase-review.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
console.log(JSON.stringify({ phases: actual.map(({ id, calculated, imported, energy }) => [id, calculated.value, imported.value, energy.value]),
  controlsPassed: report.controlsPassed, deck: report.staticEpJsonDigest }, null, 2));
