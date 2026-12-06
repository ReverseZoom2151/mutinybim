// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildViewScene, canonicalJson, sceneToSvg, siteOf } from "@permitzip/bim-kernel";
import { compareOperationsSnapshots, sha512, snapshotDigest, type OperationsBasis, type OperationsSnapshot, type OperationWindow } from "./scenario.mjs";

const [mode, directory, baselinePin, optionPin] = process.argv.slice(2);
if (!directory || (mode !== "--record" && mode !== "--verify")) {
  throw new Error("Usage: verify.mts --record NEW_DIR or --verify DIR BASELINE_SHA512 SCENARIO_SHA512");
}

const model = createShowcaseDemoModel("synthetic-operations-handover");
const saved = sha512(canonicalJson(model));
const viewIds = ["view-plan-l1", "view-plan-dh-l1"] as const;
const drawings = viewIds.map((viewId) => ({ viewId, svg: sceneToSvg(buildViewScene(model, viewId).scene) }));
const site = siteOf(model);
assert.ok(site.location?.timeZoneOffsetHours !== undefined && site.designConditions?.length, "Need authored design days and an explicit fixed offset");
const occupancy = ["sp-104", "sp-217"].map((spaceId) => {
  const row = model.elements[spaceId];
  if (row?.kind !== "space") throw new Error("Missing synthetic occupancy scope");
  return {
    spaceId,
    declaredPeople: row.occupants ?? null,
    useId: row.use?.useId ?? null,
    useLibraryId: row.use?.libraryId ?? null,
    useRevision: row.use?.revision ?? null,
    densityPeoplePerM2: row.use?.occupantsPerM2 ?? null,
  };
});
const basis: OperationsBasis = {
  model: { id: model.modelId, revision: model.revision, digest: saved },
  drawings: drawings.map(({ viewId, svg }) => ({ viewId, digest: sha512(svg) })),
  weather: {
    source: "authored_design_days", clock: "local_standard_time", utcOffsetMinutes: site.location.timeZoneOffsetHours * 60,
    siteDigest: sha512(canonicalJson(site.location)), designDaysDigest: sha512(canonicalJson(site.designConditions)),
    designDayIds: site.designConditions.map((day) => day.id),
  },
  occupancy,
};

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
  for (const drawing of basis.drawings) {
    assert.equal(sha512(readFileSync(join(directory, `${drawing.viewId}.svg`))), drawing.digest, "Retained drawing bytes changed");
  }
  const retainedWeather = JSON.parse(readFileSync(join(directory, "weather-basis.json"), "utf8")) as { location: unknown; designConditions: unknown };
  assert.equal(sha512(canonicalJson(retainedWeather.location)), basis.weather.siteDigest, "Retained weather location changed");
  assert.equal(sha512(canonicalJson(retainedWeather.designConditions)), basis.weather.designDaysDigest, "Retained authored design days changed");
  const read = (file: string): OperationsSnapshot => JSON.parse(readFileSync(join(directory, file), "utf8")) as OperationsSnapshot;
  console.log(JSON.stringify(compareOperationsSnapshots(read("baseline.json"), baselinePin, read("scenario.json"), optionPin, basis), null, 2));
}
assert.equal(sha512(canonicalJson(model)), saved, "A schedule comparison must not edit the native source");
