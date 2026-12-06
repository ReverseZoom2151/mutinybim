/** @jest-environment node */
import { asElementId } from "@permitzip/bim-kernel";
import { runPackCalc, PackSet } from "@permitzip/bim-pack";
import { to } from "@permitzip/bim-units";
import { CIVIL_PACK } from "../src/pack";
import { CIVIL_SITE_UTILITIES_READ } from "../src/pack-reads";
import { CivilSiteWorkLimit } from "../src/site-work-budget";
import { gradingSurfaceRecord } from "../src/surfaces";
import { cutFillBetween } from "../src/tin-volume";
import { analyzeSiteUtilities, analyzeSiteUtilitiesBounded } from "../src/utility-checks";
import { broadTerrain, campusUtilities, terrainGrid } from "./fixtures/site-work";

it("keeps all regular overlap volumes exact without lowering the allowed TIN face count", () => {
  const result = cutFillBetween(terrainGrid(60, "existing"), terrainGrid(60, "proposed", 0.25));
  expect(to(result.overlapArea, "m2")).toBeCloseTo(360_000, 4);
  expect(to(result.fill, "m3")).toBeCloseTo(90_000, 4);
  expect(to(result.cut, "m3")).toBeCloseTo(0, 6);
});

it("stops a broad-face overlay before retaining too many grid references and returns no calc values", () => {
  const existing = broadTerrain(1024, "existing");
  const proposed = broadTerrain(1024, "proposed");
  expect(() => cutFillBetween(existing, proposed)).toThrow("triangle grid entries limit");
  const ex = gradingSurfaceRecord(asElementId(existing.id), existing);
  const pr = gradingSurfaceRecord(asElementId(proposed.id), proposed);
  const base = campusUtilities(0, proposed);
  const model = { ...base, elements: { ...base.elements, [ex.id]: ex, [pr.id]: pr } };
  const pack = PackSet.create([CIVIL_PACK]);
  for (const calc of ["civil.surface_cut_fill", "civil.earthwork_balance"]) {
    const result = runPackCalc(pack, { calc, inputs: { existingId: ex.id, proposedId: pr.id }, model });
    expect(result).toMatchObject({ ok: true, run: { values: [], issues: expect.arrayContaining([expect.objectContaining({ severity: "error", message: expect.stringContaining("No partial result") })]) } });
  }
});

it("also limits expensive bucket scanning when the proposed index fits", () => {
  const broad = broadTerrain(1500, "existing");
  const expanded = { ...broad, points: terrainGrid(24, "existing").points, faces: broad.faces.map(() => ({ a: 0, b: 24, c: 624 })) };
  expect(() => cutFillBetween(expanded, terrainGrid(24, "proposed", 0.25))).toThrow("triangle grid visits limit");
});

it("keeps ordinary site utility answers identical and refuses dense crossing or cover overloads", () => {
  const ground = terrainGrid(12, "proposed", 0.25);
  const normal = campusUtilities(90, ground);
  const analysis = analyzeSiteUtilitiesBounded(normal);
  expect(analysis).toEqual(analyzeSiteUtilities(normal));
  expect(analysis.crossings).toHaveLength(60);
  expect(new Set(analysis.pipes.map(({ serviceKind }) => serviceKind))).toEqual(new Set(["civil.water", "civil.sanitary", "civil.storm"]));
  expect(() => CIVIL_SITE_UTILITIES_READ.run(campusUtilities(1, ground, "long"), {})).toThrow("sample stations limit");
  expect(() => CIVIL_SITE_UTILITIES_READ.run(campusUtilities(3500, ground, "dense"), {})).toThrow(CivilSiteWorkLimit);
  expect(() => CIVIL_SITE_UTILITIES_READ.run(campusUtilities(3500, ground, "dense"), {})).toThrow("candidate pair visits limit");
});
