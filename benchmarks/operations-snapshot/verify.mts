// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "@permitzip/bim-kernel";
import { compareOperationsSnapshots, sha512, snapshotDigest, type OperationsSnapshot, type OperationWindow } from "./scenario.mjs";
import { captureSyntheticOperationsBasis, reopenSyntheticOperationsArchive } from "./showcase-basis.mjs";

const [mode, directory, baselinePin, optionPin] = process.argv.slice(2);
if (!directory || (mode !== "--record" && mode !== "--verify")) {
  throw new Error("Usage: verify.mts --record NEW_DIR or --verify DIR BASELINE_SHA512 SCENARIO_SHA512");
}

const { model, saved, drawings, site, occupancy, basis } = captureSyntheticOperationsBasis();

function windows(start: number, end: number): readonly OperationWindow[] {
  return [
    { fromMinute: 0, toMinute: start, mode: "setback" },
    { fromMinute: start, toMinute: end, mode: "normal" },
    { fromMinute: end, toMinute: 1440, mode: "setback" },
  ];
}
function snapshot(id: string, studio: readonly OperationWindow[], hall: readonly OperationWindow[]): OperationsSnapshot {
  return { format: "mutiny-synthetic-operations-v1", id, basis,
    schedules: [{ spaceId: "sp-104", windows: studio }, { spaceId: "sp-217", windows: hall }] };
}

if (mode === "--record") {
  mkdirSync(directory);
  const baseline = snapshot("synthetic-handover", windows(480, 1080), windows(360, 1320));
  const option = snapshot("synthetic-adjusted-hours", windows(450, 1020), windows(360, 1200));
  const a = snapshotDigest(baseline);
  const b = snapshotDigest(option);
  const compare = (changed: OperationsSnapshot, pin = snapshotDigest(changed)) =>
    compareOperationsSnapshots(baseline, a, changed, pin, basis);
  const diff = compare(option, b);
  assert.deepEqual(diff.results.map((r) => [r.addedNormalMinutes, r.removedNormalMinutes]), [[30, 60], [0, 120]]);
  assert.equal(occupancy[0]?.declaredPeople, 12);
  assert.equal(occupancy[1]?.declaredPeople, null);
  const weatherDrift = { ...option, basis: { ...basis, weather: { ...basis.weather, utcOffsetMinutes: -240 } } };
  const occupancyDrift = { ...option, basis: { ...basis, occupancy: occupancy.map((row) => ({ ...row, declaredPeople: 12 })) } };
  const wrongRevision = { ...option, basis: { ...basis, model: { ...basis.model, revision: basis.model.revision + 1 } } };
  const wrongDrawing = { ...option, basis: { ...basis, drawings: basis.drawings.map((row) => ({ ...row, digest: sha512("replaced drawing") })) } };
  const overlap = { ...option, schedules: [{ spaceId: "sp-104", windows: windows(450, 1020).map((w, i) => i === 1 ? { ...w, fromMinute: 440 } : w) }, option.schedules[1]!] };
  const malformedScope = { ...option, schedules: [option.schedules[0]!, option.schedules[0]!] };
  assert.throws(() => compare(weatherDrift), /Weather or clock/);
  assert.throws(() => compare(occupancyDrift), /Occupancy assumptions/);
  assert.throws(() => compare(wrongRevision), /model or revision changed/);
  assert.throws(() => compare(wrongDrawing), /drawing bytes or view changed/);
  assert.throws(() => compare(overlap), /without gaps or overlaps/);
  assert.throws(() => compare(malformedScope), /duplicate operator schedule/);
  assert.throws(() => compare(weatherDrift, b), /retained content pin/);
  const write = (name: string, obj: unknown) => writeFileSync(join(directory, name), JSON.stringify(obj, null, 2) + "\n", { flag: "wx" });
  write("baseline.json", baseline);
  write("scenario.json", option);
  write("comparison.json", { ...diff, mutationControlsRejected: 7 });
  write("weather-basis.json", { location: site.location, designConditions: site.designConditions });
  for (const { viewId, svg } of drawings) writeFileSync(join(directory, `${viewId}.svg`), svg, { flag: "wx" });
  console.log(JSON.stringify({ baselinePin: a, optionPin: b, sourceRevision: model.revision, diff, mutationControlsRejected: 7 }, null, 2));
} else {
  assert.ok(baselinePin && optionPin, "Supply both independently retained SHA-512 pins");
  console.log(JSON.stringify(reopenSyntheticOperationsArchive(directory, baselinePin, optionPin, basis).diff, null, 2));
}
assert.equal(sha512(canonicalJson(model)), saved, "A schedule comparison must not edit the native source");
