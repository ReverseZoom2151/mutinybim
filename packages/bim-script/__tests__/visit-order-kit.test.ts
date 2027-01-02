/**
 * @jest-environment node
 *
 * #5289 slice 1: routes.visitOrder proposes the order to visit points from a start, in lengths a script writes.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, visitOrder as kernelVisitOrder, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { routes, runScript, sliceModel, units, type VisitOrder, type VisitOrderPoint } from "../src";

installFirstPartyAddOns();

const ft = units.ft;
const at = (x: number, y: number, id?: string): VisitOrderPoint => ({ x: ft(x), y: ft(y), ...(id ? { id } : {}) });
const inFt = (m: VisitOrder["total"]) => units.in_(m, "ft");

describe("routes.visitOrder", () => {
  it("takes lengths in any unit and gives lengths back, with each point's id in order", () => {
    // Nearest-first goes east to A, back west past the start to B, then all the way east to C.
    const plan = routes.visitOrder({ start: at(0, 0), points: [at(1, 0, "A"), at(-1.5, 0, "B"), { x: units.in(120), y: units.mm(0), id: "C" }] });
    expect(plan.method).toBe("exact");
    expect(plan.order).toEqual([1, 0, 2]);
    expect(plan.ids).toEqual(["B", "A", "C"]);
    expect(plan.legs.map(inFt).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([1.5, 2.5, 9]);
    expect(inFt(plan.total)).toBeCloseTo(13, 9);
    expect(inFt(plan.nearestFirstTotal)).toBeCloseTo(15, 9);
    expect(inFt(plan.saving)).toBeCloseTo(2, 9);
  });

  it("gives what the kernel gives, as a loop and to a fixed end, in square-run distances", () => {
    const points = Array.from({ length: 16 }, (_, i) => at((i * 7) % 23, (i * 11) % 17));
    const mm = points.map((p) => ({ x: units.in_(p.x, "mm"), y: units.in_(p.y, "mm") }));
    const end = at(30, 0);
    for (const [shape, kernelShape] of [[{ loop: true }, { loop: true }], [{ end }, { end: { x: units.in_(end.x, "mm"), y: 0 } }]] as const) {
      const plan = routes.visitOrder({ start: at(0, 0), points, distance: "square", ...shape });
      const kernel = kernelVisitOrder({ start: { x: 0, y: 0 }, points: mm, distance: "square", ...kernelShape });
      if (kernel.status !== "ordered") throw new Error(kernel.message);
      expect(plan.method).toBe("improved");
      expect(plan.order).toEqual(kernel.order);
      expect(plan.legs).toHaveLength(points.length + 1);
      expect(units.in_(plan.total, "mm")).toBeCloseTo(kernel.total, 6);
      expect(plan.ids.every((id) => id === null)).toBe(true);
      expect(units.in_(plan.total, "mm")).toBeLessThanOrEqual(units.in_(plan.nearestFirstTotal, "mm") + 1e-9);
    }
  });

  it("refuses too many points by name, a loop with an end, and lengths it can't read", () => {
    const many = Array.from({ length: 501 }, (_, i) => at(i, 0));
    expect(() => routes.visitOrder({ start: at(0, 0), points: many })).toThrow(/501 points is more than the 500.*too_many_points/);
    expect(() => routes.visitOrder({ start: at(0, 0), points: [], loop: true, end: at(1, 1) })).toThrow(/end_with_loop/);
    expect(() => routes.visitOrder({ start: { x: 3 as never, y: ft(0) }, points: [] })).toThrow(/start.x must be a length, such as units.mm\(3\)/);
    expect(() => routes.visitOrder({ start: { x: { ...ft(1), unit: "ft" } as never, y: ft(0) }, points: [] })).toThrow(/extra unit field/);
    expect(() => routes.visitOrder({ start: at(0, 0), points: [{ x: ft(1) } as never] })).toThrow(/points\[0\] needs x and y/);
    expect(() => routes.visitOrder({ start: at(0, 0), points: [], order: "fast" } as never)).toThrow(/Unknown routes.visitOrder option "order"/);
    expect(() => routes.visitOrder({ start: at(0, 0), points: [], distance: "manhattan" as never })).toThrow(/bad_distance/);
  });

  it("runs as the worked example does, ordering fourteen detectors as an open path and as a loop", async () => {
    const example = (await import("../examples/visit-order")).default;
    const empty: ModelState = { modelId: "visit-order", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const out = await runScript(example, { slice: sliceModel(empty, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });
    const reports = "report" in out ? out.report ?? [] : [];
    const [open, loop] = reports.map((r) => r.value as { method: string; order: string[]; totalFt: number; nearestFirstFt: number });
    expect(open).toMatchObject({ method: "improved", totalFt: 198, nearestFirstFt: 230 });
    expect(open!.order).toHaveLength(14);
    expect(new Set(open!.order).size).toBe(14);
    expect(loop!.totalFt).toBeGreaterThan(open!.totalFt);
    expect(loop!.totalFt).toBeLessThanOrEqual(loop!.nearestFirstFt);
  });
});
