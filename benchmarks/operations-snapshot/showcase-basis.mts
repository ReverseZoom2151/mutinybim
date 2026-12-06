// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { buildViewScene, canonicalJson, sceneToSvg, siteOf } from "@permitzip/bim-kernel";
import { compareOperationsSnapshots, sha512, type OperationsBasis, type OperationsSnapshot } from "./scenario.mjs";

export function captureSyntheticOperationsBasis() {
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
  return { model, saved, drawings, site, occupancy, basis };
}

export function reopenSyntheticOperationsArchive(directory: string, baselinePin: string, optionPin: string, basis = captureSyntheticOperationsBasis().basis) {
  for (const drawing of basis.drawings) {
    assert.equal(sha512(readFileSync(join(directory, `${drawing.viewId}.svg`))), drawing.digest, "Retained drawing bytes changed");
  }
  const retainedWeather = JSON.parse(readFileSync(join(directory, "weather-basis.json"), "utf8")) as { location: unknown; designConditions: unknown };
  assert.equal(sha512(canonicalJson(retainedWeather.location)), basis.weather.siteDigest, "Retained weather location changed");
  assert.equal(sha512(canonicalJson(retainedWeather.designConditions)), basis.weather.designDaysDigest, "Retained authored design days changed");
  const read = (file: string): OperationsSnapshot => JSON.parse(readFileSync(join(directory, file), "utf8")) as OperationsSnapshot;
  return { basis, diff: compareOperationsSnapshots(read("baseline.json"), baselinePin, read("scenario.json"), optionPin, basis) };
}
