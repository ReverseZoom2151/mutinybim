// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asRevision, buildViewScene, canonicalJson, DEFAULT_SETTINGS, sceneToSvg, siteOf, type ModelState } from "@permitzip/bim-kernel";
import { resolveDoorOperation } from "@permitzip/bim-pack-architecture";
import { compileModelToEpJson, validateEpJsonDocument } from "@permitzip/bim-pack-thermal";
import { runScriptThroughCoreTools } from "../../packages/bim-mcp/src/examples";
import { reviewOpeningMotion, type MotionInput } from "../operations-motion/motion.mjs";
import { reviewPhaseAperture, type Phase } from "../operations-phase-review/review.mjs";
import { compareOperationsSnapshots, sha512, snapshotDigest, type OperationsBasis, type OperationsSnapshot, type OperationWindow } from "../operations-snapshot/scenario.mjs";

const BUILD = readFileSync(new URL("./fixture.ts", import.meta.url), "utf8");
const AMEND = readFileSync(new URL("./amend.ts", import.meta.url), "utf8");
const ASSETS = ["apparatus-bay", "library-reading-room"] as const;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const CLOCK = { kind: "local_standard_time", utcOffsetMinutes: -300 } as const;
const PHASES = [
  { id: "departure", fromSecond: 30_600, toSecond: 30_660 },
  { id: "return", fromSecond: 30_720, toSecond: 30_780 },
  { id: "recovery", fromSecond: 30_780, toSecond: 30_840 },
] as const satisfies readonly Phase[];

const json = (value: unknown) => `${canonicalJson(value)}\n`;
const timing = (start: number, end: number): readonly OperationWindow[] => [
  { fromMinute: 0, toMinute: start, mode: "setback" },
  { fromMinute: start, toMinute: end, mode: "normal" },
  { fromMinute: end, toMinute: 1440, mode: "setback" },
];

function modelBasis(model: ModelState) {
  const view = Object.values(model.elements).find((row) => row.kind === "view" && row.name === "Synthetic replay plan");
  const door = model.elements["fixture-opening"];
  const space = model.elements["fixture-space"];
  const site = siteOf(model);
  assert.ok(view && door?.kind === "opening" && door.openingType === "door" && space?.kind === "space");
  assert.equal(model.elements[door.hostId]?.kind, "wall");
  const drawing = sceneToSvg(buildViewScene(model, view.id).scene);
  const weather = { location: site.location, designConditions: site.designConditions };
  assert.equal(weather.location?.timeZoneOffsetHours, CLOCK.utcOffsetMinutes / 60);
  assert.equal(weather.designConditions?.length, 2);
  const deck = compileModelToEpJson(model);
  assert.equal(validateEpJsonDocument(deck.epJson).ok, true);
  const fenestration = deck.epJson["FenestrationSurface:Detailed"];
  const found = Object.entries(fenestration ?? {}).filter(([key]) => key.endsWith(`_${door.id}`));
  assert.equal(found.length, 1, "The static deck must contain one occurrence of the selected native opening");
  const deckOpening = found[0]![1];
  const deckOpeningCornersM = [1, 2, 3, 4].map((n) => {
    const corner = ["x", "y", "z"].map((axis) => deckOpening[`vertex_${n}_${axis}_coordinate`]);
    assert.ok(corner.every((value) => typeof value === "number" && Number.isFinite(value)), "The retained static opening must have four readable corners");
    return corner as number[];
  });
  assert.ok(!Object.keys(deck.epJson).some((key) => key.startsWith("AirflowNetwork:")));
  const basis: OperationsBasis = {
    model: { id: model.modelId, revision: model.revision, digest: snapshotDigest(model) },
    drawings: [{ viewId: view.id, digest: sha512(drawing) }],
    weather: { source: "authored_design_days", clock: CLOCK.kind, utcOffsetMinutes: CLOCK.utcOffsetMinutes,
      siteDigest: snapshotDigest(weather.location), designDaysDigest: snapshotDigest(weather.designConditions),
      designDayIds: weather.designConditions!.map((day) => day.id) },
    occupancy: [{ spaceId: space.id, declaredPeople: space.occupants ?? null, useId: space.use?.useId ?? null,
      useLibraryId: space.use?.libraryId ?? null, useRevision: space.use?.revision ?? null, densityPeoplePerM2: space.use?.occupantsPerM2 ?? null }],
  };
  return { basis, drawing, deck: deck.jsonText, deckOpeningCornersM, weather,
    opening: { id: door.id, hostId: door.hostId, position: door.position, offsetMm: door.offset,
      operation: resolveDoorOperation(door, model.elements), widthMm: door.width, heightMm: door.height } };
}

function history(id: string, basis: OperationsBasis, windows: readonly OperationWindow[]): OperationsSnapshot {
  return { format: "mutiny-synthetic-operations-v1", id, basis, schedules: [{ spaceId: "fixture-space", windows }] };
}

async function exercise(asset: (typeof ASSETS)[number]): Promise<Readonly<Record<string, string>>> {
  const library = asset === "library-reading-room";
  const start: ModelState = { modelId: `fictional-${asset}`, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const buildOptions = { repoRoot: process.cwd(), values: { library } };
  // Only these disposable models are approved and saved. No deployed host or solver is involved.
  const first = await runScriptThroughCoreTools(start, BUILD, { ...buildOptions, apply: true });
  assert.ok(first.ok, JSON.stringify(first.preview));
  const baselineModel = first.model;
  const baseline = modelBasis(baselineModel);
  const pending = await runScriptThroughCoreTools(baselineModel, AMEND, { ...buildOptions, apply: false });
  assert.equal(pending.preview?.status, "previewed");
  assert.equal(snapshotDigest(pending.model), baseline.basis.model.digest, "An unsaved revision must not alter the baseline");
  const edited = await runScriptThroughCoreTools(baselineModel, AMEND, { ...buildOptions, apply: true });
  assert.ok(edited.ok, JSON.stringify(edited.preview));
  const revised = modelBasis(edited.model);
  assert.ok(revised.basis.model.revision > baseline.basis.model.revision);
  assert.notEqual(revised.basis.model.digest, baseline.basis.model.digest);
  assert.notEqual(revised.basis.drawings[0]?.digest, baseline.basis.drawings[0]?.digest, "The retained plan must show the revised position");
  assert.notEqual(sha512(revised.deck), sha512(baseline.deck), "The fixed deck must carry the geometry revision");
  assert.equal(revised.opening.offsetMm - baseline.opening.offsetMm, library ? 300 : 600);
  assert.equal(revised.opening.hostId, baseline.opening.hostId);
  const deckVertexDeltasM = baseline.deckOpeningCornersM.map((corner, index) =>
    revised.deckOpeningCornersM[index]!.map((value, axis) => Number((value - corner[axis]!).toFixed(6))));
  assert.deepEqual(deckVertexDeltasM, Array.from({ length: 4 }, () => [library ? 0.3 : 0.6, 0, 0]));
  assert.deepEqual(revised.basis.weather, baseline.basis.weather);
  assert.deepEqual(revised.basis.occupancy, baseline.basis.occupancy);
  assert.equal(baseline.basis.occupancy[0]?.declaredPeople, library ? 18 : null);

  const windowsBefore = library ? timing(540, 1020) : timing(470, 570);
  const windowsOption = library ? timing(570, 960) : timing(500, 600);
  const before = history("baseline", baseline.basis, windowsBefore);
  const option = history("schedule-only", baseline.basis, windowsOption);
  const revisedBefore = history("revised-geometry-baseline", revised.basis, windowsBefore);
  const revisedOption = history("revised-geometry-schedule", revised.basis, windowsOption);
  const compare = (a: OperationsSnapshot, b: OperationsSnapshot) =>
    compareOperationsSnapshots(a, snapshotDigest(a), b, snapshotDigest(b), a.basis);
  const beforeComparison = compare(before, option);
  const revisedComparison = compare(revisedBefore, revisedOption);
  const expected = library ? [0, 90] : [30, 30];
  assert.deepEqual(beforeComparison.results.map((r) => [r.addedNormalMinutes, r.removedNormalMinutes]), [expected]);
  assert.deepEqual(revisedComparison.results, beforeComparison.results);
  assert.throws(() => compare(before, revisedOption), /Pinned model or revision changed/);

  function operation(peak: number, startSecond: number, scenario: OperationsSnapshot): ReturnType<typeof reviewOpeningMotion> {
    const input: MotionInput = { clock: CLOCK, openingId: revised.opening.id, virtualLimitMm: library ? 2000 : 2300, modeledMarginMm: 250,
      knots: [0, peak, peak, 0].map((modeledOpeningHeightMm, i) => ({ second: startSecond + [0, 60, 120, 240][i]!, modeledOpeningHeightMm })) };
    return reviewOpeningMotion(revised.opening, input, { clock: CLOCK, windows: scenario.schedules[0]!.windows });
  }
  const factors = [0.5, 0.75];
  const motion = library ? (() => {
    assert.throws(() => operation(1000, 30_600, revisedOption), /Only native ROLLINGUP/);
    return { status: "native_operation_unsupported", modeledHeightUncertainty: null,
      phases: reviewPhaseAperture(PHASES, null, [], factors), outcome: "no_geometry_or_energy_result" };
  })() : (() => {
    const admitted = operation(1800, 30_600, revisedOption);
    const inadmissible = operation(1800, 28_800, revisedOption);
    const thresholdControl = operation(2100, 30_600, revisedOption);
    assert.equal(admitted.motionStatus, "inside_declared_model");
    assert.equal(inadmissible.motionStatus, "withheld_outside_declared_model");
    assert.ok(inadmissible.blockedIntervals.length > 0);
    assert.equal(inadmissible.grossApertureGeometry, null);
    assert.equal(thresholdControl.remainingModeledMarginMm, -50);
    assert.equal(thresholdControl.grossApertureGeometry, null);
    const modeledHeightUncertainty = [-100, 0, 100].map((deltaMm) => {
      const sample = operation(1800 + deltaMm, 30_600, revisedOption);
      assert.equal(sample.motionStatus, "inside_declared_model");
      return { mode: "assumed_height_variation_not_site_tolerance", deltaMm,
        phaseGeometry: reviewPhaseAperture(PHASES, sample.grossApertureGeometry, [], factors) };
    });
    const phases = reviewPhaseAperture(PHASES, admitted.grossApertureGeometry, [], factors);
    assert.deepEqual(phases.map((row) => row.calculated.value), [172.8, 259.2, 86.4]);
    return { status: "declared_geometric_motion_only", admitted, inadmissible, thresholdControl, modeledHeightUncertainty, phases };
  })();
  assert.ok(motion.phases.every((row) => row.energy.value === null));
  assert.equal(snapshotDigest(baselineModel), baseline.basis.model.digest);
  const prefix = `${asset}-`;
  return {
    [`${prefix}baseline.model.json`]: json(baselineModel), [`${prefix}revised.model.json`]: json(edited.model),
    [`${prefix}baseline.plan.svg`]: baseline.drawing, [`${prefix}revised.plan.svg`]: revised.drawing,
    [`${prefix}baseline.static.epJSON`]: baseline.deck, [`${prefix}revised.static.epJSON`]: revised.deck,
    [`${prefix}weather.json`]: json(baseline.weather), [`${prefix}schedules.json`]: json([before, option, revisedBefore, revisedOption]),
    [`${prefix}review.json`]: json({ asset, baselineOpening: baseline.opening, revisedOpening: revised.opening, deckVertexDeltasM, beforeComparison, revisedComparison,
      modelRevisions: [baseline.basis.model.revision, revised.basis.model.revision], staleGeometryPairingRefused: true, motion,
      actualFacility: false, measuredSiteTolerance: false, liveControl: false, solverRan: false, transientEnergyPlusInput: "not_prepared" }),
  };
}

function retained(path: string): Buffer {
  const info = statSync(path);
  assert.ok(info.isFile() && info.size > 0 && info.size <= MAX_FILE_BYTES, "Expected a bounded nonempty retained artifact");
  const bytes = readFileSync(path);
  assert.ok(bytes.length === info.size, "Retained artifact changed during read");
  return bytes;
}

const [mode, dir, expectedPin, extra] = process.argv.slice(2);
if (!dir || extra !== undefined || (mode === "--record" ? expectedPin !== undefined : mode !== "--verify" || !expectedPin)) {
  throw new Error("Usage: replay.mts --record NEW_DIR or --verify DIR RETAINED_MANIFEST_SHA512");
}
const archive = mode === "--verify" ? retained(join(dir, "manifest.json")) : null;
if (archive) {
  assert.match(expectedPin!, /^sha512:[a-f0-9]{128}$/);
  assert.equal(sha512(archive), expectedPin, "The retained manifest does not match its independent pin");
}
const produced = new Map<string, string>();
for (const asset of ASSETS) for (const [file, text] of Object.entries(await exercise(asset))) produced.set(file, text);
const manifest = { format: "fictional-operations-worked-replay-v1", assets: ASSETS,
  inputScripts: { build: sha512(BUILD), amend: sha512(AMEND) },
  files: [...produced.entries()].map(([file, text]) => ({ file, bytes: Buffer.byteLength(text), digest: sha512(text) })),
  realProjectData: false, solverRan: false, liveControl: false };
const serialized = json(manifest);
if (archive) {
  assert.equal(archive.toString("utf8"), serialized, "A new native replay disagrees with the retained manifest");
  for (const row of manifest.files) {
    const bytes = retained(join(dir, row.file));
    assert.equal(bytes.length, row.bytes, `Retained artifact length changed: ${row.file}`);
    assert.equal(sha512(bytes), row.digest, `Retained artifact bytes changed: ${row.file}`);
  }
} else {
  mkdirSync(dir);
  for (const [file, text] of produced) writeFileSync(join(dir, file), text, { flag: "wx" });
  writeFileSync(join(dir, "manifest.json"), serialized, { flag: "wx" });
}
console.log(JSON.stringify({ status: archive ? "reproduced_and_verified" : "recorded", manifestDigest: sha512(serialized),
  assets: ASSETS, artifacts: manifest.files.length, solverRan: false }, null, 2));
