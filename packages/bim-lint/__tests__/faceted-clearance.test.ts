/** @jest-environment node */
// Round and oval sections are measured as 12-sided rings whose corners sit on the curve, so the
// flats fall short of the real surface by r(1 - cos 15°). A measured gap is then only an upper
// bound: near the clearance the check must say so rather than pass the pair.
import type { RunSize } from "@permitzip/bim-kernel";
import { FT, IN, Model, RETURN, SUPPLY, rulesFired } from "./fixtures";

const ROUND: RunSize = { shape: "round", diameter: 24 * IN };
const RECT: RunSize = { shape: "rect", width: 24 * IN, height: 24 * IN };
const R = 12 * IN;
const FACET = R * (1 - Math.cos(Math.PI / 12));

/** Two parallel ducts, the second offset down and sideways at 45 degrees so their real faces are `gapMm` apart. */
function diagonalPair(size: RunSize, gapMm: number): Model {
  const m = new Model();
  const centres = size.shape === "round" ? gapMm + 2 * R : gapMm + 2 * R * Math.SQRT2;
  const step = centres / Math.SQRT2 / FT;
  m.duct("sa", SUPPLY, [[0, 10], [40, 10]], 9, size);
  m.duct("ra", RETURN, [[0, 10 + step], [40, 10 + step]], 9 - step, size);
  return m;
}

const soft = (m: Model) => rulesFired(m.head, []).get("clash-soft") ?? [];

describe("clearance between round sections measured as 12-sided rings", () => {
  it("reports a pair the rings show clear but whose real faces are inside the clearance, as a range", () => {
    // Real gap 15 mm, inside the 1 in. (25.4 mm) clearance. The rings measure about 35.8 mm.
    const hits = soft(diagonalPair(ROUND, 15));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatch(/may be too close: 0\.591" to 1\.408" from (Supply|Return) Air 1 .*\(clearance 0'-1"/);
    expect(rulesFired(diagonalPair(ROUND, 15).head, []).get("clash-hard") ?? []).toEqual([]);
  });

  it("passes a pair when even the least possible real gap clears the clearance", () => {
    // Real gap 30 mm; the rings say about 50.8 mm, and that less both facets (2 x 10.4 mm) is still over 25.4 mm.
    expect(50.8 - 2 * FACET).toBeGreaterThan(25.4);
    expect(soft(diagonalPair(ROUND, 30))).toEqual([]);
  });

  it("keeps rectangular sections exact: a 30 mm gap passes and a 20 mm gap is reported as measured", () => {
    expect(soft(diagonalPair(RECT, 30))).toEqual([]);
    const hits = soft(diagonalPair(RECT, 20));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatch(/is 0\.787" from (Supply|Return) Air 1/);
    expect(hits[0]).not.toMatch(/may be too close/);
  });
});
