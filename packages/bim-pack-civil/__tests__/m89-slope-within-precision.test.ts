/**
 * @jest-environment node
 *
 * Idea #89 (Mike's idea bank), first step: a storm pipe drawn at the 0.50 %
 * minimum whose inverts put it at 0.499 % is short by less than the precision
 * the inverts are given to. It reads "within precision" as an info note, not a
 * warning; a pipe at 0.46 % still fails with its shortfall in mm. Findings are
 * ranked by shortfall, the largest first.
 */
import type { ModelState, UnitSystem } from "@permitzip/bim-kernel";
import { runPackLint } from "@permitzip/bim-pack";
import { to } from "@permitzip/bim-units";
import { CIVIL_PARAM } from "../src/ids";
import { slopeFindings } from "../src/checks";
import { solveStormNetwork, stormOptionsIn } from "../src/network";
import { CIVIL_SET, commit, segmentOf, syntheticSiteModel } from "./fixtures/synthetic-site";

const MODEL = "m89-site";

function inUnits(model: ModelState, units: UnitSystem): ModelState {
  return { ...model, settings: { ...model.settings, unitSystem: units } };
}

/** The synthetic site with P103 (MH1 to OF1) laid at `slope` by lowering the outfall's invert. */
function siteWithP103At(slope: number, units: UnitSystem): { model: ModelState; pipe: string } {
  const site = syntheticSiteModel(MODEL);
  const pipe = segmentOf(site, "P103");
  const p103 = solveStormNetwork(site.elements).pipes.find((p) => p.id === pipe);
  const mh1 = site.elements["MH1"];
  if (!p103 || mh1?.kind !== "part") throw new Error("expected the synthetic site's P103 and MH1");
  const mh1Invert = mh1.values[CIVIL_PARAM.invertElevation] as number;
  const model = commit(site, { type: "set_element_values", elementIds: ["OF1"], values: { [CIVIL_PARAM.invertElevation]: mh1Invert - slope * to(p103.length, "mm") } });
  return { model: inUnits(model, units), pipe };
}

function p103Finding(slope: number, units: UnitSystem) {
  const { model, pipe } = siteWithP103At(slope, units);
  const net = solveStormNetwork(model.elements, stormOptionsIn(units));
  expect(net.pipes.find((p) => p.id === pipe)?.gravity?.slope).toBeCloseTo(slope, 7);
  const finding = slopeFindings(net).find((f) => f.elementIds[0] === pipe);
  if (!finding) throw new Error(`expected a slope finding on ${pipe}`);
  return { finding, model, pipe };
}

describe("#89 a slope check that respects invert precision", () => {
  it("a pipe at 0.499 % is within precision: an info note that says so, in mm", () => {
    const { finding, model, pipe } = p103Finding(0.00499, "metric");
    expect(finding.severity).toBe("info");
    expect(finding.message).toMatch(/runs at 0\.499 %, 0\.6 mm short of 0\.500 %: within the 1 mm invert precision$/);
    const linted = runPackLint(model, CIVIL_SET).filter((f) => f.rule === "civil.slope_below_minimum" && f.elementIds.includes(pipe));
    expect(linted.map((f) => [f.severity, f.message])).toEqual([["info", finding.message]]);
  });

  it("a pipe at 0.46 % still fails, with its shortfall in mm", () => {
    const { finding } = p103Finding(0.0046, "metric");
    expect(finding.severity).toBe("warning");
    expect(finding.message).toMatch(/runs at 0\.46 % slope; it needs at least 0\.50 % \(24 mm more fall\)$/);
  });

  it("the precision follows the model's units: 2 mm short is within 0.01 ft but not within 1 mm", () => {
    const site = syntheticSiteModel(MODEL);
    const length = to(solveStormNetwork(site.elements).pipes.find((p) => p.id === segmentOf(site, "P103"))!.length, "mm");
    const slope = 0.005 - 2 / length;
    const imperial = p103Finding(slope, "imperial").finding;
    expect(imperial.severity).toBe("info");
    expect(imperial.message).toMatch(/2\.0 mm short of 0\.50+ %: within the 0\.01 ft invert precision$/);
    expect(p103Finding(slope, "metric").finding.severity).toBe("warning");
  });

  it("ranks findings by shortfall, the largest first", () => {
    const net = solveStormNetwork(syntheticSiteModel(MODEL).elements, stormOptionsIn("metric"));
    const pipe = net.pipes.find((p) => p.gravity?.status === "too_flat");
    if (!pipe?.gravity) throw new Error("expected the synthetic site's below-minimum pipe");
    const at = (id: string, shortfallMm: number) => ({ ...pipe, id, gravity: { ...pipe.gravity!, slope: 0.004, minSlope: 0.005, shortfallMm } });
    const ranked = slopeFindings({ ...net, pipes: [at("A", 0.5), at("B", 12), at("C", 40), at("D", 3)] });
    expect(ranked.map((f) => [f.elementIds[0], f.severity])).toEqual([
      ["C", "warning"],
      ["B", "warning"],
      ["D", "warning"],
      ["A", "info"],
    ]);
  });
});
