/**
 * @jest-environment node
 *
 * #279: flow through the fitting where a vertical storm leader meets a
 * graded header. A leader capped at its base (a cleanout plug) can only
 * empty through the header that leaves its side, so the fitting's flow runs
 * out of the leader and the header falls away from it. The fitting reads
 * that from the runs joined to it (the cap below), not from the way the
 * header's route happened to be drawn.
 */
import { executeCommand, withUpgradePolicy, type Command, type ModelState, type RunFitting, type RunSegment, DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { branchFlow, drainageFittingIssue } from "@permitzip/bim-pack-plumbing";

const FT = 304.8;
const PVC4 = { shape: "pipe" as const, nominalMm: 4 * 25.4, material: "pvc" as const };
const STORM = { id: "sys-st", kind: "storm" as const, name: "Storm" };

function commit(m: ModelState, command: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command));
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}

function refusal(m: ModelState, command: Command): string {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command));
  if (r.ok) throw new Error(`expected ${command.type} to be refused`);
  return r.error.message;
}

/** A 4" storm leader from 20 ft down to 8 ft at (40 ft, 0), its base capped or left open. */
function leader(capped: boolean): ModelState {
  let m: ModelState = { modelId: "m279", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  return commit(m, { type: "route_run", idPrefix: "L", levelId: "lvl-1", domain: "pipe", size: PVC4, system: STORM, elevationMm: 20 * FT, points: [{ x: 40 * FT, y: 0, elevationMm: 20 * FT }, { x: 40 * FT, y: 0, elevationMm: 8 * FT }], ...(capped ? { capEnd: true } : {}) });
}

/** The graded header, routed from the leader's side 9 ft up out to (0, 0). */
const header = (flow?: "with_points" | "against_points"): Command => ({ type: "route_run", idPrefix: "H", levelId: "lvl-1", domain: "pipe", size: PVC4, system: STORM, elevationMm: 9 * FT, from: { kind: "run_branch", segmentId: "L-s1" }, points: [{ x: 40 * FT, y: 0 }, { x: 0, y: 0 }], ...(flow ? { flow } : {}) });

const seg = (m: ModelState, id: string): RunSegment => {
  const s = m.elements[id];
  if (s?.kind !== "run_segment") throw new Error(`no segment ${id}`);
  return s;
};
const junction = (m: ModelState): RunFitting => {
  const f = Object.values(m.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.host?.segmentId === "L-s1");
  if (!f) throw new Error("no fitting on the leader");
  return f;
};

describe("#279 flow through the fitting where a leader meets a graded header", () => {
  it("a leader capped at its base empties through the header: the fitting's flow runs out of the leader and the header falls away from it", () => {
    const m = commit(leader(true), header());
    const h = seg(m, "H-s1");
    const f = junction(m);
    expect(branchFlow(m.elements, f)).toBe("out_of_host");
    // The header starts at the fitting and falls 1/8" per ft over 40 ft towards (0, 0).
    expect(h.start.x).toBeCloseTo(40 * FT, 0);
    expect(h.start.z - h.end.z).toBeCloseTo(40 * (0.125 * 25.4), 0);
    // Flow turns vertical to horizontal there, so it is a wye made for that, and drainage finds nothing wrong.
    expect(f.label).toMatch(/combination wye/i);
    expect(drainageFittingIssue(m.elements, f)).toBeNull();
  });

  it("drawing the header's flow out along its points is accepted, not refused as sloping away from the tee", () => {
    const m = commit(leader(true), header("with_points"));
    expect(branchFlow(m.elements, junction(m))).toBe("out_of_host");
    expect(drainageFittingIssue(m.elements, junction(m))).toBeNull();
  });

  it("a header drawn to fall into a capped leader is refused: nothing below carries the flow away", () => {
    expect(refusal(leader(true), header("against_points"))).toMatch(/slopes down into the .* but the run it joins is capped below it, so nothing carries the flow away; slope it away/);
  });

  it("a leader cut into straight lengths is read down through them to its cap", () => {
    // Cut 4 ft down: L-s1 runs 20 ft to 16 ft, X-s1 the rest down to the cap. The header leaves L-s1.
    const cut = commit(leader(true), { type: "split_run", idPrefix: "X", segmentId: "L-s1", atMm: 4 * FT });
    const m = commit(cut, { ...header(), elevationMm: 18 * FT } as Command);
    const h = seg(m, "H-s1");
    expect(branchFlow(m.elements, junction(m))).toBe("out_of_host");
    expect(h.start.z).toBeGreaterThan(h.end.z);
    expect(drainageFittingIssue(m.elements, junction(m))).toBeNull();
  });

  it("routes an upper pickup into a capped leader draining through a lower header", () => {
    const outlet = commit(leader(true), header());
    const m = commit(outlet, { ...header(), idPrefix: "upper", elevationMm: 15 * FT } as Command);
    const pickup = seg(m, "upper-s1");
    expect(pickup.start.z).toBeLessThan(pickup.end.z);
    const id = pickup.links.start?.elementId;
    const fitting = id && m.elements[id];
    if (!fitting || fitting.kind !== "run_fitting") throw new Error("Missing pickup junction");
    expect(branchFlow(m.elements, fitting)).toBe("into_host");
    expect(branchFlow(m.elements, junction(m))).toBe("out_of_host");
    expect(drainageFittingIssue(m.elements, fitting)).toBeNull();
  });

  it("preserves discharge when the header is drawn back toward the leader", () => {
    const m = commit(leader(true), {
      type: "route_run", idPrefix: "reverse", levelId: "lvl-1", domain: "pipe", size: PVC4, system: STORM,
      elevationMm: 9 * FT, to: { kind: "run_branch", segmentId: "L-s1" },
      points: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0 }],
    });
    const h = seg(m, "reverse-s1");
    expect(h.start.z).toBeLessThan(h.end.z);
    expect(branchFlow(m.elements, junction(m))).toBe("out_of_host");
    expect(drainageFittingIssue(m.elements, junction(m))).toBeNull();
  });

  it("an open leader still takes a branch draining into it, as before", () => {
    const m = commit(leader(false), header());
    const h = seg(m, "H-s1");
    expect(branchFlow(m.elements, junction(m))).toBe("into_host");
    expect(h.end.z).toBeGreaterThan(h.start.z);
    expect(drainageFittingIssue(m.elements, junction(m))).toBeNull();
  });
});
