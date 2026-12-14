/**
 * @jest-environment node
 *
 * A Station 0 style fixture with one planted pair: when several agents build
 * one model, one thing gets built twice. Two slabs, or two parts of one
 * category, on more than 90% of the same footprint are reported once.
 */
import { withUpgradePolicy } from "@permitzip/bim-kernel";
import { DUPLICATE_PIPE_RULE, LintEngine, NEARBY_FAMILY_RULE } from "../src";
import { config, engineFor, FT, Model } from "./fixtures";

const rule = "duplicate-footprint";

function slab(m: Model, id: string, outline: ReadonlyArray<readonly [number, number]>, levelId = "lvl-1"): void {
  withUpgradePolicy(
    () => true,
    () => m.ok({ type: "create_element", kind: "slab", elementId: id, levelId, placement: { kind: "area", outline: outline.map(([x, y]) => ({ x: x * FT, y: y * FT })) }, size: { thicknessMm: 200 } }),
  );
}

const hits = (m: Model) => engineFor(m.head).check({ config: config() }).filter((f) => f.rule === rule);

describe("duplicate-footprint", () => {
  it("keeps the threshold strict at 90 percent of the smaller slab", () => {
    const m = new Model();
    slab(m, "a", [[0, 0], [10, 0], [10, 10], [0, 10]]);
    slab(m, "b", [[1, 0], [11, 0], [11, 10], [1, 10]]);
    expect(hits(m)).toEqual([]);
  });

  it("reports 825 mm same-family spacing for review, excluding 1 m and above", () => {
    const m = new Model();
    m.placeDiffuser("d1", { x: 0, y: 0 });
    m.placeDiffuser("d2", { x: 825, y: 0 });
    m.placeDiffuser("d3", { x: 1825, y: 0 });
    const check = new LintEngine([NEARBY_FAMILY_RULE]);
    check.build(m.head);
    expect(check.check({ config: config() }).map((f) => f.elementIds)).toEqual([["d1", "d2"]]);
    expect(hits(m)).toEqual([]);
  });

  it("requires a shared service, at most 150 mm separation and at least 100 mm overlap", () => {
    function compare(y: number, x: number, kind: "domestic_cold_water" | "domestic_hot_water" = "domestic_cold_water") {
      const m = new Model();
      withUpgradePolicy(() => true, () => {
        for (const id of ["a", "b"]) {
          m.ok({
            type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", elevationMm: 1800,
            system: { id: id + "-sys", kind: id === "a" ? "domestic_cold_water" : kind, name: "Test " + id },
            size: { shape: "pipe", nominalMm: 25.4, material: "copper" },
            points: id === "a" ? [{ x: 0, y: 0 }, { x: 2000, y: 0 }] : [{ x: 3000, y }, { x, y }],
          });
        }
      });
      const check = new LintEngine([DUPLICATE_PIPE_RULE]);
      check.build(m.head);
      return check.check({ config: config() });
    }
    expect(compare(150, 1900)).toHaveLength(1);
    expect(compare(151, 1900)).toHaveLength(0);
    expect(compare(150, 1901)).toHaveLength(0);
    expect(compare(150, 1900, "domestic_hot_water")).toHaveLength(0);
  });

  it("reports two diffusers built on one spot once, naming both", () => {
    const m = new Model();
    m.placeDiffuser("d1", { x: 10 * FT, y: 10 * FT });
    m.placeDiffuser("d2", { x: 10 * FT + 20, y: 10 * FT });
    const found = hits(m);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "warning", elementIds: ["d1", "d2"] });
    expect(found[0]?.message).toMatch(/d1 .* d2 share 9\d% of their footprint: probably one thing modeled twice/);
  });

  it("leaves two diffusers side by side alone", () => {
    const m = new Model();
    m.placeDiffuser("d1", { x: 10 * FT, y: 10 * FT });
    m.placeDiffuser("d2", { x: 14 * FT, y: 10 * FT });
    expect(hits(m)).toEqual([]);
  });

  it("leaves a diffuser over a unit of another category alone", () => {
    const m = new Model();
    m.placeRtu("rtu-1", { x: 10 * FT, y: 10 * FT }, 0, "lvl-1");
    m.placeDiffuser("d1", { x: 10 * FT, y: 10 * FT }, 1 * FT);
    expect(hits(m)).toEqual([]);
  });

  it("reports a slab drawn twice, and a small slab lying wholly inside a bigger one at the same height", () => {
    const m = new Model();
    slab(m, "s-main", [[0, 0], [40, 0], [40, 30], [0, 30]]);
    slab(m, "s-copy", [[0, 0], [40, 0], [40, 30], [0, 30]]);
    slab(m, "s-entry", [[10, 10], [14, 10], [14, 14], [10, 14]]);
    const pairs = hits(m).map((f) => f.elementIds);
    expect(pairs).toEqual(expect.arrayContaining([["s-copy", "s-main"], ["s-entry", "s-main"], ["s-copy", "s-entry"]]));
    expect(pairs).toHaveLength(3);
  });

  it("leaves slabs that only partly overlap, or stand on different levels, alone", () => {
    const m = new Model();
    slab(m, "s-a", [[0, 0], [20, 0], [20, 20], [0, 20]]);
    slab(m, "s-b", [[15, 0], [35, 0], [35, 20], [15, 20]]);
    slab(m, "s-roof", [[0, 0], [20, 0], [20, 20], [0, 20]], "lvl-roof");
    expect(hits(m)).toEqual([]);
  });
});
