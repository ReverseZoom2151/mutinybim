/**
 * @jest-environment node
 *
 * A route that changes size through an eccentric transition keeps the
 * transition's flat side (idea 250, "Routing honours an eccentric
 * transition"). Before: the transition drew its shift, but the run beyond it
 * stayed on the connector's centreline, so the flat side was lost.
 */
import { DEFAULT_SETTINGS, planCommit, validateModel, type Command, type ModelState, type RunFitting, type RunSegment, type RunSize } from "../src";

const Z = 3000;
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air 1" };
const ECC = (flat: string) => ({ transition: { family: "duct.transition.eccentric", params: { flat } } });
const r = (width: number, height: number): RunSize => ({ shape: "rect", width, height });

let k = 0;
function submit(model: ModelState, command: Command) {
  return planCommit(model, [], { idempotencyKey: `ecc-${++k}`, baseRevision: model.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-12-14T00:00:00.000Z");
}
function ok(model: ModelState, command: Command): ModelState {
  const d = submit(model, command);
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}
function refused(model: ModelState, command: Command): string {
  const d = submit(model, command);
  if (d.ok) throw new Error(`${command.type} was expected to be refused`);
  return d.error.message;
}
function empty(): ModelState {
  const m: ModelState = { modelId: "ecc", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return ok(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
}
function trunk(size: RunSize, from = 0, to = 6000): ModelState {
  return ok(empty(), { type: "route_run", idPrefix: "T", levelId: "lvl-1", domain: "duct", size, elevationMm: Z, system: SA, points: [{ x: from, y: 0 }, { x: to, y: 0 }] });
}
const seg = (m: ModelState, id: string): RunSegment => {
  const s = m.elements[id];
  if (s?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
  return s;
};
const transitionOn = (m: ModelState, segId: string): RunFitting => {
  const f = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "transition" && e.ports.some((p) => p.link?.elementId === segId));
  if (!f) throw new Error("no transition");
  return f;
};

describe("a route continued through an eccentric transition", () => {
  it("preserves the selected elbow and the inherited height through two turns after a flat-top transition", () => {
    const m = ok(trunk(r(400, 300)), {
      type: "route_run", idPrefix: "N", levelId: "lvl-1", domain: "duct", size: r(400, 200), system: SA,
      from: { kind: "run_end", elementId: "T-s1", port: "end" }, fittings: ECC("top"),
      points: [{ x: 10000, y: 0, fitting: { family: "duct.elbow.mitred" } }, { x: 10000, y: 4000 }, { x: 14000, y: 4000 }],
    });
    const elbows = Object.values(m.elements)
      .filter((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "elbow")
      .sort((a, b) => a.position.y - b.position.y);
    expect(elbows.map((e) => [e.position, e.family])).toEqual([
      [{ x: 10000, y: 0, z: Z + 50 }, "duct.elbow.mitred"],
      [{ x: 10000, y: 4000, z: Z + 50 }, "duct.elbow.radius"],
    ]);
    expect(seg(m, "N-s3").end.z + 100).toBe(Z + 150);
    expect(validateModel(m)).toEqual([]);
  });

  it("flat on one side: the run beyond moves sideways by the transition's shift, so that side stays flush", () => {
    const m = ok(trunk(r(600, 200)), { type: "route_run", idPrefix: "N", levelId: "lvl-1", domain: "duct", size: r(400, 200), system: SA, from: { kind: "run_end", elementId: "T-s1", port: "end" }, fittings: ECC("left"), points: [{ x: 10000, y: 100 }] });
    const n = seg(m, "N-s1");
    expect(n.start).toEqual({ x: 6000, y: 100, z: Z });
    expect(n.end).toEqual({ x: 10000, y: 100, z: Z });
    // The trunk's left face (y = 300) and the new run's (100 + 200) line up.
    expect(n.start.y + 200).toBe(0 + 300);
    const t = transitionOn(m, "N-s1");
    expect(t.family).toBe("duct.transition.eccentric");
    expect(t.ports.find((p) => p.link?.elementId === "T-s1")?.position).toEqual({ x: 6000, y: 0, z: Z });
    expect(t.ports.find((p) => p.link?.elementId === "N-s1")?.position).toEqual({ x: 6000, y: 100, z: Z });
    expect(validateModel(m)).toEqual([]);
  });

  it("flat on top: with no height given, the run beyond is raised by the shift, so the tops line up", () => {
    const m = ok(trunk(r(400, 300)), { type: "route_run", idPrefix: "N", levelId: "lvl-1", domain: "duct", size: r(400, 200), system: SA, from: { kind: "run_end", elementId: "T-s1", port: "end" }, fittings: ECC("top"), points: [{ x: 10000, y: 0 }] });
    const n = seg(m, "N-s1");
    expect(n.start.z).toBe(Z + 50);
    expect(n.end.z).toBe(Z + 50);
    expect(n.start.z + 100).toBe(Z + 150);
    expect(validateModel(m)).toEqual([]);
  });

  it("ending on a larger run: the run before the transition sits off the connector's centreline the same way", () => {
    const m = ok(trunk(r(600, 200), 10000, 16000), { type: "route_run", idPrefix: "N", levelId: "lvl-1", domain: "duct", size: r(400, 200), elevationMm: Z, system: SA, to: { kind: "run_end", elementId: "T-s1", port: "start" }, fittings: ECC("left"), points: [{ x: 4000, y: -100 }] });
    const n = seg(m, "N-s1");
    expect(n.start).toEqual({ x: 4000, y: -100, z: Z });
    expect(n.end).toEqual({ x: 10000, y: -100, z: Z });
    expect(validateModel(m)).toEqual([]);
  });

  it("rejects even a shallow drift away from the flat face on a long leg", () => {
    const why = refused(trunk(r(600, 200)), { type: "route_run", idPrefix: "N", levelId: "lvl-1", domain: "duct",
      size: r(400, 200), system: SA, from: { kind: "run_end", elementId: "T-s1", port: "end" },
      fittings: ECC("left"), points: [{ x: 46000, y: 0 }] });
    expect(why).toMatch(/eccentric transition/);
  });

  it("keeps the right face aligned through an expansion and leaves a concentric reduction centered", () => {
    const route = { type: "route_run", idPrefix: "N", levelId: "lvl-1", domain: "duct", system: SA,
      from: { kind: "run_end", elementId: "T-s1", port: "end" } } as const;
    const expanded = ok(trunk(r(400, 200)), { ...route, size: r(600, 200), fittings: ECC("right"), points: [{ x: 10000, y: 100 }] });
    expect(seg(expanded, "N-s1").start.y - 300).toBe(-200);
    expect(validateModel(expanded)).toEqual([]);
    const centered = ok(trunk(r(600, 200)), { ...route, size: r(400, 200), points: [{ x: 10000, y: 0 }] });
    expect(seg(centered, "N-s1").start.y).toBe(0);
    expect(validateModel(centered)).toEqual([]);
  });

  it("a next point left on the connector's centreline is refused with where it has to go", () => {
    const why = refused(trunk(r(600, 200)), { type: "route_run", idPrefix: "N", levelId: "lvl-1", domain: "duct", size: r(400, 200), system: SA, from: { kind: "run_end", elementId: "T-s1", port: "end" }, fittings: ECC("left"), points: [{ x: 10000, y: 0 }] });
    expect(why).toMatch(/^Past the eccentric transition at the end of .+, the run's centreline sits .+ to the left of the connector's \(looking out of it\), so its flat side stays flush; put the route's next point on that line/);
  });
});
