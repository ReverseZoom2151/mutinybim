// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asRevision, buildViewScene, DEFAULT_SETTINGS, sceneToSvg, type ModelState } from "@permitzip/bim-kernel";
import { resolveDoorOperation } from "@permitzip/bim-pack-architecture";
import { compileModelToEpJson, validateEpJsonDocument } from "@permitzip/bim-pack-thermal";
import { runScriptThroughCoreTools } from "../../packages/bim-mcp/src/examples";
import { snapshotDigest, type OperationWindow } from "../operations-snapshot/scenario.mjs";
import { reviewOpeningMotion, type MotionInput } from "./motion.mjs";

const output = process.argv[2];
if (!output) throw new Error("Usage: verify.mts NEW_OUTPUT_DIR");
const start: ModelState = { modelId: "synthetic-operations-motion-only", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const source = readFileSync(new URL("./fixture.ts", import.meta.url), "utf8");
// Explicitly approved only inside this separate disposable in-memory fixture.
const prepared = await runScriptThroughCoreTools(start, source, { repoRoot: process.cwd(), apply: true });
assert.ok(prepared.ok, JSON.stringify(prepared.preview));
const model = prepared.model;
const modelPin = snapshotDigest(model);
const view = Object.values(model.elements).find((el) => el.kind === "view" && el.name === "Synthetic offline motion plan");
assert.ok(view);
const svg = sceneToSvg(buildViewScene(model, view.id).scene);
const readDoor = (id: string) => {
  const opening = model.elements[id];
  assert.ok(opening?.kind === "opening" && opening.openingType === "door" && model.elements[opening.hostId]?.kind === "wall");
  return { id, operation: resolveDoorOperation(opening, model.elements), widthMm: opening.width, heightMm: opening.height };
};
const door = readDoor("synthetic-motion-door");
const other = readDoor("synthetic-fixed-control");
assert.deepEqual(door, { id: "synthetic-motion-door", operation: "ROLLINGUP", widthMm: 3000, heightMm: 2400 });

const clock = { kind: "local_standard_time", utcOffsetMinutes: -300 } as const;
const windows: readonly OperationWindow[] = [
  { fromMinute: 0, toMinute: 470, mode: "setback" },
  { fromMinute: 470, toMinute: 570, mode: "normal" },
  { fromMinute: 570, toMinute: 1440, mode: "setback" },
];
const operator = { clock, windows };
const motion = (peak: number, fromSecond = 28_800): MotionInput => ({
  clock, openingId: door.id, virtualLimitMm: 2200, modeledMarginMm: 250,
  knots: [0, peak, peak, 0].map((modeledOpeningHeightMm, index) => ({
    second: fromSecond + [0, 60, 180, 240][index]!, modeledOpeningHeightMm,
  })),
});
const accepted = reviewOpeningMotion(door, motion(1800), operator);
const blocked = reviewOpeningMotion(door, motion(2100), operator);
const late = reviewOpeningMotion(door, motion(1800, 34_140), operator);
assert.equal(accepted.motionStatus, "inside_declared_model");
assert.equal(accepted.remainingModeledMarginMm, 150);
assert.equal(accepted.energyInputStatus, "withheld_no_dynamic_aperture_adapter");
assert.deepEqual(accepted.grossApertureGeometry?.map((row) => row.grossApertureM2), [0, 5.4, 5.4, 0]);
assert.equal(blocked.motionStatus, "withheld_outside_declared_model");
assert.equal(blocked.remainingModeledMarginMm, -150);
assert.equal(blocked.grossApertureGeometry, null);
assert.equal(blocked.energyInputStatus, "withheld_motion_unresolved");
assert.equal(late.energyInputStatus, "withheld_motion_unresolved");
assert.equal(late.grossApertureGeometry, null);
assert.ok(late.blockedIntervals.some((row) => row.fromSecond === 34_200), "Catch the precise operator-window crossing");
assert.notEqual(accepted.motionDigest, blocked.motionDigest);
assert.equal(reviewOpeningMotion(door, motion(1950), operator).remainingModeledMarginMm, 0);

assert.throws(() => reviewOpeningMotion(door, motion(2500), operator), /gross opening envelope/);
assert.throws(() => reviewOpeningMotion(other, { ...motion(1000), openingId: other.id }, operator), /Only native ROLLINGUP/);
assert.throws(() => reviewOpeningMotion(door, { ...motion(1000), clock: { ...clock, utcOffsetMinutes: -240 } }, operator), /clocks differ/);
assert.throws(() => reviewOpeningMotion(door, { ...motion(1000), openingId: other.id }, operator), /another opening/);

const first = compileModelToEpJson(model);
const repeat = compileModelToEpJson(model);
assert.equal(accepted.liveControl, false);
assert.equal(blocked.liveControl, false);
assert.equal(first.jsonText, repeat.jsonText);
assert.equal(validateEpJsonDocument(first.epJson).ok, true);
const fenestrations = Object.keys(first.epJson["FenestrationSurface:Detailed"] ?? {});
assert.ok(fenestrations.some((key) => key.includes(door.id)), "The fixed native door must be represented");
assert.ok(!first.jsonText.includes(accepted.motionDigest) && !first.jsonText.includes(blocked.motionDigest));
assert.ok(!Object.keys(first.epJson).some((kind) => kind.startsWith("AirflowNetwork:")));
assert.equal(snapshotDigest(model), modelPin);

mkdirSync(output);
const report = { modelId: model.modelId, revision: model.revision, modelPin, operator,
  originalInputs: [motion(1800), motion(2100), motion(1800, 34_140)],
  accepted, blocked, late, malformedOrUnsupportedControlsRejected: 4, fixedEpJsonDigest: first.digest,
  nativeDoorReachedStaticExport: true, transientMotionEncoded: false, solverRan: false };
writeFileSync(join(output, "report.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
writeFileSync(join(output, "static.epJSON"), first.jsonText, { flag: "wx" });
writeFileSync(join(output, "native-plan.svg"), svg, { flag: "wx" });
console.log(JSON.stringify({ revision: report.revision, nativeDoor: door, controls: report.malformedOrUnsupportedControlsRejected,
  statuses: [accepted.energyInputStatus, blocked.energyInputStatus, late.energyInputStatus], fixedEpJsonDigest: first.digest }, null, 2));
