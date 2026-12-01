/**
 * @jest-environment node
 *
 * Issue #257, part 2: the Plumbing add-on's lint and check messages print
 * lengths in the units the model is shown in (`settings.unitSystem`; feet and
 * inches when it has none), through the kernel's `lengthText`.
 *
 * Each case is a sentence that read the same on a metric model before the
 * change:
 * - a basement below the sewer: "Basement (floor -10'-0") is below the sewer at MH-1 (invert -8'-6") …"
 * - a drain reaching the manhole low: "Building sewer reaches MH-1 0.4 ft below its invert …"
 * - a long drain with no cleanout: "… runs 120.3 ft without a cleanout (max 100 ft for 4" drain …"
 * Nominal pipe sizes (4" drain) stay as they are.
 */
import { withUpgradePolicy, type Command, type ModelState, type RunSize } from "@permitzip/bim-kernel";
import { installFirstPartyPacks } from "@permitzip/bim-kernel/packs";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding, type RuleDef } from "@permitzip/bim-lint";
import { PLUMBING_GAS_PACK, outfallWalk, plumbingRules } from "../src";
import { drainageRules } from "../src/lint/drainage";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";
import { SewerSite } from "./p13-fixtures";

const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * 25.4, material: "pvc" });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };

function metric(model: ModelState): ModelState {
  return { ...model, settings: { ...model.settings, unitSystem: "metric" } };
}

function messages(model: ModelState, rules: readonly RuleDef[], rule: string): string[] {
  const e = new LintEngine(rules);
  e.build(model, []);
  return e
    .check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } })
    .filter((f: Finding) => f.rule === rule)
    .map((f) => f.message);
}

class TestBuilding extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

describe("r257 plumbing notes in display units", () => {
  beforeAll(() => installFirstPartyPacks([PLUMBING_GAS_PACK]));

  it("a basement below the sewer: feet and inches on an imperial model, millimetres on a metric one", () => {
    const b = new DrainageBuilding();
    b.manhole({ invertFt: -8.5, rimFt: -2, confidence: "verified" });
    b.drains("bsmt", "lvl-b", 3, 8);
    expect(messages(b.head, drainageRules, "sewer-floor-needs-pump")).toEqual([`Basement (floor -10'-0") is below the sewer at MH-1 (invert -8'-6"): 3 drainage loads can't drain by gravity and need a sewage pump (IPC 712.1)`]);
    expect(messages(metric(b.head), drainageRules, "sewer-floor-needs-pump")).toEqual(["Basement (floor -3 048 mm) is below the sewer at MH-1 (invert -2 591 mm): 3 drainage loads can't drain by gravity and need a sewage pump (IPC 712.1)"]);
    expect(messages(metric(b.head), drainageRules, "sewer-floor-needs-backwater")).toEqual(["Basement (floor -3 048 mm) is below the manhole cover at MH-1 (-610 mm): 3 drainage loads need a backwater valve (IPC 715.1)"]);
  });

  it("a drain reaching the manhole below its invert says by how much in the model's units", () => {
    const site = (invertFt: number): SewerSite => {
      const s = new SewerSite();
      s.manhole({ invertFt, rimFt: -20 });
      s.drawDrain();
      s.slope([
        [-300, -400],
        [-400, -500],
      ]);
      s.linkToPart("mh-1");
      return s;
    };
    const lowestInvertMm = (s: SewerSite): number => {
      const first = s.segments[0];
      const lowest = first ? outfallWalk(s.model(), first).profile.at(-1)?.downstreamInvertMm : undefined;
      if (lowest === undefined) throw new Error("no profile");
      return lowest;
    };
    const s = site((lowestInvertMm(site(-20)) + 0.4 * FT) / FT);
    const first = s.segments[0];
    if (!first) throw new Error("no drain");
    const below = (model: ModelState) => outfallWalk(model, first).findings.find((f) => f.code === "below_invert")?.message;
    expect(below(s.model())).toBe(`Building sewer reaches MH-1 0'-4 13/16" below its invert: it can't drain by gravity`);
    expect(below(metric(s.model()))).toBe("Building sewer reaches MH-1 122 mm below its invert: it can't drain by gravity");
  });

  it("a long drain with no cleanout: the run and the limit in one unit, the nominal size kept", () => {
    const b = new TestBuilding();
    b.ok({
      type: "route_run",
      idPrefix: "san-main",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(4),
      elevationMm: 12 * FT,
      system: SAN,
      points: [
        { x: 0, y: 0, elevationMm: 12 * FT },
        { x: 0, y: 0, elevationMm: 0 },
        { x: 120 * FT, y: 0, elevationMm: 0 },
        { x: 120 * FT, y: 20 * FT, elevationMm: 0 },
      ],
    });
    const spacing = (model: ModelState) => messages(model, plumbingRules, "cleanout-required-missing").filter((m) => /without a cleanout/.test(m));
    const imperial = spacing(b.head);
    expect(imperial.length).toBeGreaterThan(0);
    for (const m of imperial) expect(m).toMatch(/^Horizontal drain .* runs \d+'-\d+(?: \d+\/\d+)?" without a cleanout \(max 100'-0" for 4" drain; /);
    const inMetric = spacing(metric(b.head));
    expect(inMetric).toHaveLength(imperial.length);
    for (const m of inMetric) {
      expect(m).toMatch(/^Horizontal drain .* runs \d[\d ]* mm without a cleanout \(max 30 480 mm for 4" drain; /);
      expect(m).not.toMatch(/\d ft\b|'-/);
    }
  });
});
