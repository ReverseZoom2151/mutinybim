// SPDX-License-Identifier: Apache-2.0
/**
 * Run on an empty model, open Cycle practice and start Walk. Face the bike and
 * press E. W cruises, Shift+W sprints, A and D steer and Space brakes.
 * Hold X for a wheelie, tap F for a bunny hop and press E to get off.
 */
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

const mm = units.mm;
const enamel = "#138279", rubber = "#23282d", alloy = "#afb9c1", leather = "#a14a24";
const radius = 300;
const polygon = (points: readonly (readonly [number, number])[]) =>
  parts.polygon(points.map(([u, v]) => [mm(u), mm(v)] as const));

function bicycle() {
  const b = parts.part("Courtyard bicycle", { type: "600 mm wheels", category: "generic" });
  let index = 0;
  const next = () => `piece${++index}`;
  const rod = (x: number, y: number, z: number, diameter: number, length: number, material: string) => {
    const id = next();
    b.cylinder({ axis: "y", diameter: mm(diameter), length: mm(length) }, { id, material, x: mm(x), y: mm(y), z: mm(z) });
    return id;
  };
  const tube = (x: number, z: number, endX: number, endZ: number, width: number, y = 0, material = enamel) => {
    const id = next();
    const scale = width / (2 * Math.hypot(endX - x, endZ - z));
    const u = (z - endZ) * scale, v = (endX - x) * scale;
    b.extrude(polygon([[x - u, z - v], [endX - u, endZ - v], [endX + u, endZ + v], [x + u, z + v]]),
      { id, material, on: "side", from: mm(y - width / 2), to: mm(y + width / 2) });
    return id;
  };
  // Each wheel has a dark tyre, a silver rim, fine spokes and a single amber reflector.
  const wheel = (x: number) => {
    const band = (inner: number, outer: number, width: number, material: string) => {
      const id = next(), a = Math.PI / 48;
      const point = (r: number, sign: number) => [x + sign * r * Math.sin(a), radius + r * Math.cos(a)] as const;
      b.extrude(polygon([point(inner, -1), point(inner, 1), point(outer, 1), point(outer, -1)]),
        { id, material, on: "side", from: mm(-width / 2), to: mm(width / 2) });
      return id;
    };
    const ring = (features: string[], count: number) => {
      const id = next();
      b.pattern(features, { around: "y", count, center: [mm(x), mm(0), mm(radius)] }, { id });
      return [...features, id];
    };
    return [
      ...ring([band(268, radius, 40, rubber), band(256, 268, 26, alloy)], 48),
      ...ring([tube(x, radius, x, radius + 256, 4, 0, alloy)], 20),
      rod(x, 0, radius, 44, 112, alloy), rod(x, 0, radius + 210, 34, 12, "#ff9824"),
    ];
  };

  // The bicycle faces +X. The fork and the handlebars turn as a unit.
  const fork = [tube(500, 635, 500, 875, 42), tube(500, 875, 440, 1010, 30, 0, alloy), rod(440, 0, 1010, 24, 570, alloy)];
  fork.push(rod(500, 0, 643, 36, 116, enamel));
  rod(-135, 0, 770, 30, 114, enamel);
  const crank = [rod(-20, -59, 310, 140, 8, rubber), rod(-20, 0, 310, 52, 152, alloy)];
  // Equal sprockets give the crank and wheels the same cadence.
  const rear = [rod(-500, -59, 300, 140, 8, rubber)];
  tube(-500, 370, -20, 380, 8, -59, alloy);
  tube(-500, 230, -20, 240, 8, -59, alloy);
  for (const side of [-1, 1]) {
    fork.push(tube(500, 300, 500, 650, 24, side * 46), rod(440, 228 * side, 1010, 34, 120, leather));
    tube(-500, 300, -20, 310, 22, side * 46);
    tube(-500, 300, -135, 770, 22, side * 46);
    // Right foot starts 42 degrees above forward, left foot half a turn behind.
    const angle = 42 * Math.PI / 180;
    const px = -20 - side * 150 * Math.cos(angle), pz = 310 - side * 150 * Math.sin(angle);
    crank.push(tube(-20, 310, px, pz, 20, side * 74, alloy), rod(px, 120 * side, pz, 36, 94, rubber));
  }
  tube(-20, 310, -160, 840, 36);
  tube(-20, 310, 500, 666, 44);
  tube(-140, 760, 500, 810, 32);
  b.box({ length: mm(218), width: mm(134), height: mm(42) }, { x: mm(-160), base: mm(828), material: leather });
  b.symbol(["coarse", "medium"], { shapes: [
    polygon([[-800, -24], [800, -24], [800, 24], [-800, 24]]),
    polygon([[420, -288], [460, -288], [460, 288], [420, 288]]),
    polygon([[-269, -67], [-51, -67], [-51, 67], [-269, 67]]),
  ] });

  b.instanceParam("rolled", { label: "Travel", kind: "length", min: 0, max: 2 * Math.PI * radius, default: 0 });
  b.instanceParam("steer", { label: "Steering", kind: "angle", min: -28, max: 28, default: 0 });
  const spin = (child: string, parent: string, x: number, z: number) => ({
    kind: "revolute", id: `spin_${child}`, name: `Turn ${child}`, parent, child,
    axis: { at: { x, y: 0, z }, along: "y" }, value: { formula: "rolled / 300 * 57.29577951" },
  }) as const;
  b.mechanism({
    bodies: [
      { id: "fork", name: "Fork and bars", features: fork },
      { id: "front", name: "Front wheel", features: wheel(500) },
      { id: "rear", name: "Rear wheel", features: [...rear, ...wheel(-500)] },
      { id: "crank", name: "Crank and pedals", features: crank },
    ],
    joints: [
      { kind: "revolute", id: "steering", name: "Steering", parent: "ground", child: "fork", axis: { at: { x: 500, y: 0, z: 300 }, along: "z" }, value: { param: "steer" } },
      spin("front", "fork", 500, 300), spin("rear", "ground", -500, 300), spin("crank", "ground", -20, 310),
    ],
    closures: [],
  });
  const grip = (side: number) => ({ kind: "bar", body: "fork", at: [mm(440), mm(side * 228), mm(1010)], out: [0, 0, 1], along: [0, 1, 0], thickness: mm(34) }) as const;
  return b.drive({
    name: "Bicycle", cycle: true, seat: { x: mm(-160), z: mm(870) }, forwardDeg: 0,
    topSpeed: mm(6200), acceleration: mm(2800), turnDegPerSec: 95, rolled: "rolled", steered: "steer",
    grips: { left: grip(1), right: grip(-1) },
  });
}

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Placed a bicycle in a practice yard with a view for starting a ride." },
  reads: { levels: true, kinds: ["slab"] },
  parameters: {},
  run(ctx) {
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.cycle", definition: bicycle().build() }] });
    const level = building.level(ctx, { name: "Cycle yard", elevation: mm(0) });
    const east = Math.max(0, ...ctx.model.ofKind("slab").flatMap(({ outline }) => outline.map(({ x }) => x + 5000)));
    const at = (x: number, y: number) => ({ x: mm(east + x), y: mm(y) });
    building.floor(ctx, { level, points: [at(0, 0), at(30000, 0), at(30000, 14000), at(0, 14000)], thickness: mm(150) });
    equipment.place(ctx, { level, type: "example.cycle", mark: "PRACTICE-1", at: at(3000, 5000) });
    documents.view3d(ctx, { name: "Cycle practice", projection: "perspective", eye: { ...at(2550, 3800), z: mm(1540) }, target: { ...at(3000, 5000), z: mm(650) }, fovDeg: 64, orthoHeight: mm(5000) });
    ctx.label("Open Cycle practice, start Walk and press E by the bicycle. W cruises, Shift+W sprints, X holds a wheelie and F hops.");
  },
});
