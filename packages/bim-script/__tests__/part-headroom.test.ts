/**
 * @jest-environment node
 *
 * IDEA-418: the part builder says how close a part is to its limits, and a
 * limit that is hit refuses with the number used and the cap.
 */
import { partModelSchema2, profileLoopSchema } from "@permitzip/bim-kernel";
import { PART_LIMITS, PartBuildError, parts, units } from "../src";

const { mm } = units;

/** A gear-like outline: `teeth` teeth of `perTooth` corners each. */
function gear(teeth: number, perTooth: number): [ReturnType<typeof mm>, ReturnType<typeof mm>][] {
  const n = teeth * perTooth;
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    const r = i % perTooth < perTooth / 2 ? 100 : 80;
    return [mm(Math.round(r * Math.cos(a) * 1000) / 1000), mm(Math.round(r * Math.sin(a) * 1000) / 1000)];
  });
}

describe("PartBuilder.headroom", () => {
  it("reports each limit's use, cap and room left, through check()", () => {
    const b = parts.part("Gear", { type: "12T", category: "generic" });
    b.extrude(parts.polygon(gear(12, 10)), { on: "plan", to: mm(20) });
    b.box({ length: mm(50), width: mm(50), height: mm(10) });
    const { headroom } = b.check();
    const by = Object.fromEntries(headroom.limits.map((l) => [l.limit, l]));
    expect(by.sketches).toEqual({ limit: "sketches", used: 2, cap: 200, left: 198 });
    expect(by.features).toEqual({ limit: "features", used: 2, cap: 400, left: 398 });
    expect(by.polygonCorners).toEqual({ limit: "polygonCorners", used: 120, cap: 120, left: 0 });
    expect(by.loopEdges).toEqual({ limit: "loopEdges", used: 120, cap: 400, left: 280 });
    expect(headroom.tightest).toBe("polygonCorners");
    expect(headroom.summary).toContain("most polygon corners 120 of 120");
    expect(headroom.summary).toMatch(/least room: most polygon corners \(0 left\)\.$/);
    expect(b.headroom()).toEqual(headroom);
  });

  it("refuses a polygon over the corner cap with its corner count", () => {
    // CE-002: a 16-tooth gear at ten corners a tooth.
    expect(() => parts.polygon(gear(16, 10))).toThrow(new PartBuildError("A polygon has at most 120 corners; this one has 160."));
  });

  it("refuses the 201st sketch with the number already used and the cap", () => {
    const b = parts.part("Drum", { type: "D", category: "generic" });
    for (let i = 0; i < 200; i++) b.box({ length: mm(10), width: mm(10), height: mm(10) }, { x: mm(i * 20) });
    expect(b.headroom().limits.find((l) => l.limit === "sketches")).toMatchObject({ used: 200, left: 0 });
    expect(() => b.box({ length: mm(10), width: mm(10), height: mm(10) })).toThrow("The part already has 200 sketches, the most it can hold (200); combine profiles or use pattern.");
  });

  it("keeps the kit's limits equal to the kernel's part-model schema", () => {
    // The schema refuses one more than its cap as too big, and not the cap itself.
    const tooBig = (schema: { safeParse(v: unknown): { success: boolean; error?: { issues: readonly { code: string }[] } } }, n: number) =>
      (schema.safeParse(new Array(n).fill(null)).error?.issues ?? []).some((i) => i.code === "too_big");
    const shape = partModelSchema2.shape;
    const pairs = [
      [shape.sketches, PART_LIMITS.sketches],
      [shape.profiles, PART_LIMITS.profiles],
      [shape.features, PART_LIMITS.features],
      [shape.referencePlanes, PART_LIMITS.planes],
      [profileLoopSchema.shape.edges, PART_LIMITS.loopEdges],
    ] as const;
    for (const [schema, cap] of pairs) expect([tooBig(schema, cap), tooBig(schema, cap + 1)]).toEqual([false, true]);
  });
});
