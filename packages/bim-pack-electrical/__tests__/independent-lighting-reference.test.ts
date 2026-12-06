/** @jest-environment node */
/**
 * Two synthetic electric-light references with no production oracle imports.
 * Point-source distance/cosine law: https://ies.org/definitions/inverse-square-law/
 * Oblique incidence derivation: https://ntrs.nasa.gov/citations/19710016467
 *
 * These fixtures check direct illuminance, level/head elevation, and sampled
 * grade Z only, with horizontal receiver normals. They are not spectrum, luminaire certification, weather,
 * refraction, occlusion, or surface material / reflectance references.
 */
import {
  asElementId, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision,
} from "@permitzip/bim-kernel";
import { CIVIL_PACK, gradingSurfaceRecord } from "@permitzip/bim-pack-civil";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { qty } from "@permitzip/bim-units";
import { ELECTRICAL_PACK, evaluateExteriorSitePhotometrics, evaluateNormalPhotometrics, type PhotometricGridPoint } from "../src";

const mmPerFt = 304.8;
const point = (xFt: number, yFt: number) => ({ x: xFt * mmPerFt, y: yFt * mmPerFt });
const xySquare = (lo: number, hi: number) => [point(lo, lo), point(hi, lo), point(hi, hi), point(lo, hi)];
const toleranceFc = 0.00501; // Half of the published 0.01 fc rounding plus floating point noise.
const SOURCE = [
  "IESNA:LM-63-2002", "[TEST] SYNTHETIC-DIRECT-REFERENCE", "TILT=NONE",
  "1 -1 1 3 1 1 1 0.1 0.1 0.0", "1.0 1.0 20.0", "0 45 90", "0", "1000 500 0",
].join("\n");
const PACKS = PackSet.create([ELECTRICAL_PACK, CIVIL_PACK]);

function oracle(xFt: number, yFt: number, riseFt: number, lightLoss: number): number {
  const horizontalFt = Math.hypot(xFt, yFt);
  const inclinationDeg = Math.atan2(horizontalFt, riseFt) * 180 / Math.PI;
  // This authored file is axisymmetric with three collinear angular samples.
  const intensityCd = 1000 * (1 - inclinationDeg / 90);
  const distanceFt = Math.hypot(horizontalFt, riseFt);
  // One candela normal to a target one foot away is one footcandle.
  return lightLoss * intensityCd * (riseFt / distanceFt) / distanceFt ** 2;
}

function check(engine: readonly PhotometricGridPoint[], targets: readonly { xFt: number; yFt: number; zFt: number }[],
  source: { xFt: number; yFt: number; zFt: number; lightLoss: number }): void {
  expect(engine).toHaveLength(targets.length);
  for (const { xFt, yFt, zFt } of targets) {
    const sample = engine.find((p) => Math.abs(p.xMm - xFt * mmPerFt) < 0.001 && Math.abs(p.yMm - yFt * mmPerFt) < 0.001);
    if (!sample) throw new Error("Missing sample at " + xFt + ", " + yFt + " ft.");
    expect(sample.zMm / mmPerFt).toBeCloseTo(zFt, 7);
    expect(sample.indirectFc).toBeUndefined();
    expect(sample.daylightFc).toBeUndefined();
    expect(sample.fc).toBe(sample.directFc);
    const expected = oracle(xFt - source.xFt, yFt - source.yFt, source.zFt - zFt, source.lightLoss);
    expect(expected).toBeGreaterThan(0);
    expect(Math.abs(sample.directFc - expected)).toBeLessThanOrEqual(toleranceFc);
  }
}

function model(id: string, levelElevationFt: number, pointFt: number, mountFt: number, lightLoss: number, pole = false): ModelState {
  const commands: Command[] = [
    { type: "create_level", levelId: "run-level", name: "Synthetic proof datum", elevationMm: levelElevationFt * mmPerFt },
    { type: "save_part_types", types: [{ typeId: "analytic-source", definition: {
      familyName: pole ? "Synthetic site pole" : "Synthetic normal luminaire", typeName: "Point source",
      category: "lighting_fixture", hosting: pole ? "floor" : "ceiling",
      typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
      geometry: [{ kind: "box", center: [0, 0, pole ? 4 * mmPerFt : 0], size: [50, 50, pole ? 8 * mmPerFt : 50] }],
      symbol: [{ kind: "circle", center: [0, 0], radius: 25 }],
      source: { kind: "builtin", libraryVersion: "synthetic" },
    } }] },
    { type: "place_part", partId: "source", typeId: "analytic-source", levelId: "run-level", position: point(pointFt, pointFt),
      offsetMm: mountFt * mmPerFt, mark: "SYN-1" },
    { type: "set_element_values", elementIds: ["source"], values: { "electrical.ies_file": SOURCE, "electrical.llf": lightLoss } },
  ];
  const initial: ModelState = { modelId: id, revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const out = withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
    const result = executeCommand(m, command);
    if (!result.ok) throw new Error(command.type + ": " + result.error.message);
    return result.model;
  }, initial));
  return JSON.parse(JSON.stringify(out)) as ModelState;
}

function normal(levelFt: number, lightLoss: number) {
  const result = evaluateNormalPhotometrics(model("oracle-raised-workplane", levelFt, 6, 10, lightLoss), {
    level: "run-level", gridSpacingFt: 4, workplaneHeightIn: 24, interReflectance: false, includeFurnitureOcclusion: false,
    zonesOnly: true, zones: [{ id: "inside", name: "Raised workplane", levelId: "run-level", outline: xySquare(0, 12) }],
  });
  expect(result.spaces).toHaveLength(1);
  return result.spaces[0]!.gridPoints;
}

const gradeFt = (xFt: number) => 1.5 + (xFt - 8) / 8;

function exterior(raiseGradeFt: number, withGrade = true) {
  const m = model("oracle-graded-court", 1.5, 8, 0, 0.8, true);
  const q = (feet: number) => qty("length", feet, "ft");
  const surface = gradingSurfaceRecord(asElementId("terrain"), {
    id: "terrain", name: "Synthetic sloping court", role: "proposed", linearUnit: "ft", sourceLinearUnit: "foot",
    points: [[0, 0], [16, 0], [16, 16], [0, 16]].map(([x, y], i) => ({
      id: String(i), easting: q(x!), northing: q(y!), elevation: q(gradeFt(x!) + raiseGradeFt),
    })), faces: [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }],
  });
  const result = evaluateExteriorSitePhotometrics(withGrade ? { ...m, elements: { ...m.elements, [surface.id]: surface } } : m, {
    gridSpacingFt: 4, includeBuildingShadows: false, zonesOnly: true,
    zones: [{ id: "graded", name: "Graded site horizontal receivers", outline: xySquare(2, 14) }],
  });
  expect(result.totalExteriorLuminaires).toBe(1);
  expect(result.luminaires[0]?.mountingHeightFt).toBe(8);
  expect(result.zones).toHaveLength(1);
  return result.zones[0]!.gridPoints;
}

it("agrees with an independent angular distance/cosine reference on raised interior workplanes", () => withPackSet(PACKS, () => {
  for (const [levelFt, lightLoss] of [[24, 0.8], [38, 0.8], [38, 0.4]] as const) {
    check(normal(levelFt, lightLoss), [2, 6, 10].flatMap((xFt) => [2, 6, 10].map((yFt) => ({ xFt, yFt, zFt: levelFt + 2 }))),
      { xFt: 6, yFt: 6, zFt: levelFt + 10, lightLoss });
  }
}));

it("agrees on exterior points with an actual sloped civil surface and modeled pole head", () => withPackSet(PACKS, () => {
  for (const [raiseGradeFt, withGrade] of [[0, true], [0.5, true], [0, false]] as const) {
    const targets = [4, 8, 12].flatMap((xFt) => [4, 8, 12].map((yFt) => ({
      xFt, yFt, zFt: withGrade ? gradeFt(xFt) + raiseGradeFt : 0,
    })));
    check(exterior(raiseGradeFt, withGrade), targets, { xFt: 8, yFt: 8, zFt: 9.5, lightLoss: 0.8 });
  }
}));
