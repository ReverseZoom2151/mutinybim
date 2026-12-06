/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { asElementId, asRevision, DEFAULT_SETTINGS, DEFAULT_SITE, executeCommand, SITE_ID, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { runMutiny } from "../src/cli";
import { modelFileText } from "../src/model-file";

const encode = (s: string) => new TextEncoder().encode(s);
const length = (value: number, unit = "mm") => ({ value, unit });
const digest = (bytes: Uint8Array, alg = "sha512") => `${alg}:${createHash(alg).update(bytes).digest("hex")}`;
const L1 = asElementId("datum-level"), PAD = asElementId("pad-A");
const position = { x: 2000, y: 3000 };
const base: ModelState = {
  modelId: "synthetic-foundation", revision: asRevision(0), settings: DEFAULT_SETTINGS, connections: [],
  elements: {
    [L1]: { id: L1, version: 1, authoredRev: {}, kind: "level", elevationMm: 1000, name: "Datum level" },
    [PAD]: { id: PAD, version: 1, authoredRev: {}, kind: "component", category: "footing", classId: "struct.footing_pad",
      typeName: "Synthetic Pad", position, size: { x: 900, y: 900 }, rotationDeg: 0,
      placement: { kind: "point", levelId: L1, position, offsetMm: -200, rotationDeg: 0 } },
    [SITE_ID]: { ...DEFAULT_SITE, id: asElementId(SITE_ID), version: 1, authoredRev: {}, trueNorthDeg: 90,
      basePointShared: { eastWest: 100_000, northSouth: 200_000, elevation: 10_000 },
      crs: { crsCode: "EPSG:2283", verticalDatum: "SYNTHETIC-DATUM" } },
  },
};
const values = { fx: length(2, "kN"), fy: length(0, "N"), fz: length(-12, "kN"),
  mx: length(3, "kN.m"), my: length(0, "N.m"), mz: length(0, "N.m") };
const original = {
  schema: "foundation-source-rows/v1",
  anchors: [{ id: "A1", padId: PAD, levelId: L1, row: "A.1", axes: "model_xyz", x: length(2, "m"), y: length(3, "m"), levelOffset: length(-200) },
    { id: "A2", padId: PAD, levelId: L1, row: "A.2", axes: "model_xyz", x: length(3, "m"), y: length(3, "m"), levelOffset: length(-180) }],
  ground: [{ padId: PAD, row: "G.1", verticalDatum: "SYNTHETIC-DATUM", elevation: length(10.3, "m") }],
  reactions: [{ padId: PAD, anchorId: "A1", row: "R.1", loadCase: "Gravity", axes: "model_xyz", values }],
};
const expected = {
  schema: "foundation-source-selection/v1", modelId: base.modelId, padIds: [PAD], crsCode: "EPSG:2283", verticalDatum: "SYNTHETIC-DATUM",
  reactionAxes: "model_xyz", loadCases: ["Gravity"], lines: [{ id: "baseline", from: "A1", to: "A2" }],
};

async function invoke(model = base, rows: unknown = original, scope = expected, receipt?: string, pinnedDigest?: string) {
  const source = encode(JSON.stringify(rows));
  const selection = encode(JSON.stringify({ ...scope, sourceDigest: pinnedDigest ?? digest(source, "sha384") }));
  const disk = new Map([["saved.model.json", encode(modelFileText(model))], ["selection.json", selection], ["rows.json", source]]);
  let stdout = "", stderr = "";
  const reads: string[] = [];
  const code = await runMutiny(["foundation-source-review", "saved.model.json", "--selection", "selection.json", "--source", "rows.json",
    ...(receipt ? ["--receipt", receipt] : []), "--json"], {
    repoRoot: ".", readFile: async () => { throw new Error("Unscoped file read"); },
    readFileIfExists: async (name) => { reads.push(name); return disk.get(name) ?? null; },
    writeFile: async () => { throw new Error("The reference review does not write files"); }, stdout: (out) => { stdout += out; }, stderr: (out) => { stderr += out; },
  });
  return { code, report: stdout ? JSON.parse(stdout) : null, stderr, reads };
}

it("reopens exact structured rows and independently expected native coordinates, typed reactions and slope", async () => {
  const actual = await invoke();
  expect(actual.code).toBe(0);
  expect(actual.report).toMatchObject({ purpose: "reference_only", standing: "not_replayed", unresolved: false, pads: [{ id: PAD,
    modelMm: { x: 2000, y: 3000, z: 800 }, sharedMm: { eastWest: 97000, northSouth: 202000, elevation: 10800 }, missingLoadCases: [] }],
    lines: [{ id: "baseline", result: { runMm: 1000, riseMm: 20, slopePercent: 2 } }],
    ground: [{ row: "G.1", elevationMm: 10300 }], reactions: [{ row: "R.1", problems: [], components: expect.arrayContaining([
      { component: "fz", sourceUnit: "kN", unit: "N", value: -12000 }, { component: "mx", sourceUnit: "kN.m", unit: "N.m", value: 3000 },
    ]) }] });
  expect(actual.report.anchors[0].sharedMm).toEqual({ eastWest: 97000, northSouth: 202000, elevation: 10800 });
  expect(actual.report.basisDigest).toMatch(/^sha512:[a-f0-9]{128}$/);
  expect(await invoke(base, original, expected, actual.report.basisDigest)).toMatchObject({ code: 0, report: { standing: "matches_review" } });
  expect(actual.reads).toEqual(["saved.model.json", "selection.json", "rows.json"]);
  const rotated = withUpgradePolicy(() => true, () => executeCommand(base, { type: "set_true_north", angleDeg: 45 }));
  if (!rotated.ok) throw new Error(rotated.error.message);
  expect(await invoke(rotated.model, original, expected, actual.report.basisDigest)).toMatchObject({ code: 1, report: { standing: "review_stale" } });
});

it("isolates incorrect axes, datum, wrong units, missing components and absent load cases", async () => {
  const originalPin = digest(encode(JSON.stringify(original)), "sha384");
  const changedRows = { ...original,
    anchors: [{ ...original.anchors[0]!, axes: "north_east_down" }, original.anchors[1]!],
    ground: [{ ...original.ground[0]!, verticalDatum: "OTHER-DATUM" }],
    reactions: [{ ...original.reactions[0]!, axes: "east_north_up", values: { ...values, fx: length(1, "mm"), mz: undefined } }],
  };
  const substituted = await invoke(base, changedRows, expected, undefined, originalPin);
  expect(substituted).toMatchObject({ code: 1, report: null, stderr: "The supplier source bytes do not match the retained digest." });
  const broken = await invoke(base, changedRows, { ...expected, loadCases: ["Gravity", "Uplift"] });
  expect(broken).toMatchObject({ code: 1, report: { unresolved: true, pads: [{ missingLoadCases: ["Gravity", "Uplift"], groundMissing: true }],
    anchors: [{ row: "A.1", problem: "wrong_anchor_axes", modelMm: null }, { row: "A.2", problem: null }],
    ground: [{ problem: "wrong_ground_datum", elevationMm: null }],
    reactions: [{ problems: ["wrong_reaction_anchor", "wrong_reaction_axes", "wrong_unit:fx", "missing:mz"], components: null }],
    lines: [{ result: null }],
  } });
});
