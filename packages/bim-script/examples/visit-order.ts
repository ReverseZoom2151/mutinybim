// SPDX-License-Identifier: Apache-2.0
/**
 * Order the smoke detectors on a level for wiring from the panel.
 *
 * `routes.visitOrder` proposes the shortest order to visit points from a
 * start: an open path that ends anywhere (as a Class B circuit from the
 * panel does), an open path to a fixed `end`, or a `loop` back to the start
 * (Class A). `distance: "square"` adds up the runs along x, y and z, the way
 * conduit square to the building goes; "straight" is the direct distance.
 * Up to 12 points the answer is exact. Above that it starts nearest-first
 * and improves with 2-opt and Or-opt, with no randomness, so the same
 * devices always come back in the same order. It reads and draws nothing:
 * the numbers are centre to centre, not a wiring route.
 *
 * The script places a panel and fourteen detectors on a level of its own,
 * asks for the order as an open path and as a loop, and reports each beside
 * nearest-first. With showcase on, it reads the detectors on Showcase E-173
 * instead, whose marks SD-1 to SD-14 already follow this order.
 * Run it: `npm run example -- visit-order`.
 */
import { building, defineScript, equipment, routes, units, type VisitOrder } from "@permitzip/bim-script";

const spots: readonly (readonly [number, number])[] = [
  [6, 20], [14, 4], [22, 30], [30, 12], [8, 32], [38, 26], [46, 6], [54, 20], [16, 16], [42, 34], [26, 4], [50, 32], [34, 20], [4, 8],
];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part"] },
  parameters: {
    showcase: { type: "boolean", label: "Order the detectors on Showcase E-173", default: false },
  },
  notes: { publicNote: "Proposed a wiring order for smoke detectors from their panel. Nothing is drawn." },
  run(ctx, { showcase }) {
    const mmPoint = (p: { readonly x: number; readonly y: number }, id: string) => ({ x: units.mm(p.x), y: units.mm(p.y), id });
    const { start, points } = (() => {
      if (showcase) {
        const parts = ctx.model.ofKind("part");
        const panel = parts.find((p) => p.id === "e173-panel");
        if (!panel) throw new Error("Load the Showcase first: this reads the E-173 panel and detectors.");
        return { start: mmPoint(panel.position, panel.id), points: parts.filter((p) => p.id.startsWith("e173-sd-")).map((p) => mmPoint(p.position, p.mark || p.id)) };
      }
      const level = building.level(ctx, { name: "Visit Order Example", elevation: units.m(40) });
      const at = (x: number, y: number) => ({ x: units.ft(700 + x), y: units.ft(700 + y) });
      equipment.place(ctx, { level, type: "builtin:fire-alarm-control-panel@1", at: at(0, 18), height: units.ft(4), mark: "FACP-1" });
      const marks = spots.map((_, i) => `SD-${String.fromCharCode(65 + i)}`);
      spots.forEach(([x, y], i) => equipment.place(ctx, { level, type: "builtin:fire-alarm-smoke-detector@1", at: at(x, y), height: units.ft(9), mark: marks[i] }));
      return { start: { ...at(0, 18), id: "FACP-1" }, points: spots.map(([x, y], i) => ({ ...at(x, y), id: marks[i]! })) };
    })();

    const ft = (m: VisitOrder["total"]) => Math.round(units.in_(m, "ft") * 10) / 10;
    const classB = routes.visitOrder({ start, points, distance: "square" });
    ctx.report("Open path from the panel (Class B)", {
      method: classB.method, order: classB.ids, totalFt: ft(classB.total), nearestFirstFt: ft(classB.nearestFirstTotal), savingFt: ft(classB.saving),
    });
    const classA = routes.visitOrder({ start, points, distance: "square", loop: true });
    ctx.report("Loop back to the panel (Class A)", {
      method: classA.method, order: classA.ids, totalFt: ft(classA.total), nearestFirstFt: ft(classA.nearestFirstTotal), legsFt: classA.legs.map(ft),
    });
    ctx.label(`Ordered ${points.length} detectors: ${ft(classB.total)} ft open, ${ft(classA.total)} ft as a loop`);
  },
});
