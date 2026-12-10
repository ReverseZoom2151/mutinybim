/**
 * @jest-environment node
 *
 * Idea #89 (Mike's idea bank), first step: a storm pipe drawn at the 0.50 %
 * minimum whose inverts put it at 0.499 % is short by less than the precision
 * the reviewer supplied. The read can report "within precision" as an info note
 * but model lint still warns. A pipe at 0.46 % still shows its shortfall. Findings are
 * ranked by shortfall, the largest first.
 */
import type { ModelState, UnitSystem } from "@permitzip/bim-kernel";
import { runPackLint } from "@permitzip/bim-pack";
import { to } from "@permitzip/bim-units";
import { CIVIL_PARAM } from "../src/ids";
import { slopeFindings } from "../src/checks";
import { solveStormNetwork, stormOptionsIn } from "../src/network";
import { CIVIL_STORM_NETWORK_READ } from "../src/pack-reads";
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

function p103Finding(slope: number, units: UnitSystem, precisionMm?: number) {
  const { model, pipe } = siteWithP103At(slope, units);
  const net = solveStormNetwork(model.elements, stormOptionsIn(units));
  expect(net.pipes.find((p) => p.id === pipe)?.gravity?.slope).toBeCloseTo(slope, 7);
  const finding = slopeFindings(net, precisionMm).find((f) => f.elementIds[0] === pipe);
  if (!finding) throw new Error(`expected a slope finding on ${pipe}`);
  return { finding, model, pipe };
}

describe("#89 a slope check that respects invert precision", () => {
  it("a pipe at 0.499 % can be within supplied precision but does not pass lint", () => {
    const { finding, model, pipe } = p103Finding(0.00499, "metric", 1);
    expect(finding.severity).toBe("info");
    expect(finding.message).toMatch(/runs at 0\.499 %, 0\.598 mm short of 0\.500 %: within the supplied 1 mm invert precision$/);
    const linted = runPackLint(model, CIVIL_SET).filter((f) => f.rule === "civil.slope_below_minimum" && f.elementIds.includes(pipe));
    expect(linted.map((f) => f.severity)).toEqual(["warning"]);
    expect(CIVIL_STORM_NETWORK_READ.run(model, { invertPrecisionMm: 1 })).toMatchObject({
      invert_precision_mm: 1,
      findings: expect.arrayContaining([expect.objectContaining({ elementIds: [pipe, "MH1", "OF1"], severity: "info" })]),
    });
    expect(CIVIL_STORM_NETWORK_READ.run(model, { invertPrecisionMm: -1 })).toEqual({ refused: expect.stringContaining("positive measured precision") });
  });

  it("a pipe at 0.46 % still fails, with its shortfall in mm", () => {
    const { finding } = p103Finding(0.0046, "metric");
    expect(finding.severity).toBe("warning");
    expect(finding.message).toMatch(/runs at 0\.46 % slope; it needs at least 0\.50 % \(24 mm more fall\)$/);
  });

  it("display units do not decide if a 2 mm shortfall is within the reviewer-supplied precision", () => {
    const site = syntheticSiteModel(MODEL);
    const length = to(solveStormNetwork(site.elements).pipes.find((p) => p.id === segmentOf(site, "P103"))!.length, "mm");
    const slope = 0.005 - 2 / length;
    for (const units of ["imperial", "metric"] as const) {
      expect(p103Finding(slope, units).finding.severity).toBe("warning");
      expect(p103Finding(slope, units, 1).finding.severity).toBe("warning");
      const observed = p103Finding(slope, units, 3.048).finding;
      expect(observed.severity).toBe("info");
      expect(observed.message).toContain("within the supplied 3.048 mm invert precision");
    }
  });

  it("ranks findings by shortfall, the largest first", () => {
    const net = solveStormNetwork(syntheticSiteModel(MODEL).elements, stormOptionsIn("metric"));
    const pipe = net.pipes.find((p) => p.gravity?.status === "too_flat");
    if (!pipe?.gravity) throw new Error("expected the synthetic site's below-minimum pipe");
    const at = (id: string, shortfallMm: number) => ({ ...pipe, id, gravity: { ...pipe.gravity!, slope: 0.004, minSlope: 0.005, shortfallMm } });
    const flat = at("FLAT", 0.1);
    const backwards = at("REVERSED", 0.2);
    const ranked = slopeFindings({ ...net, pipes: [
      at("A", 0.5), at("B", 12), at("C", 40), at("D", 3),
      { ...flat, gravity: { ...flat.gravity, slope: 0 } },
      { ...backwards, gravity: { ...backwards.gravity, slope: -0.00001 } },
    ] }, 1);
    expect(ranked.map((f) => [f.elementIds[0], f.severity])).toEqual([
      ["C", "warning"],
      ["B", "warning"],
      ["D", "warning"],
      ["A", "info"],
      ["REVERSED", "warning"],
      ["FLAT", "warning"],
    ]);
  });
});
