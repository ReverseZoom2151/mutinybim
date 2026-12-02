/**
 * @jest-environment node
 *
 * MutinyBench FR-15: on the plumbing-riser example, `plumbing.proposeCleanouts`
 * on the sanitary system proposed one cleanout at the upper end of a 15 ft
 * branch and nothing on the 59 ft, 3" building drain, while the model check
 * (`cleanout-required-missing`) said that drain ran 59 ft without one (50 ft
 * is the most for a 3" drain). The proposer read only the first drain line of
 * what it was given; the kit gives it every horizontal drain of the system.
 *
 * Now every drain line in the selection is proposed on, and every spot the
 * check flags (base of a stack, spacing, change of direction, building exit)
 * gets a proposed cleanout. A stack drawn in several pieces has one base, at
 * its lowest piece. A fixture's own short drain gets no upper-end cleanout:
 * its trap is the way in.
 */
import { asElementId, elementsOfKind, withUpgradePolicy, type Command, type ModelState, type RunSegment, type RunSize } from "@permitzip/bim-kernel";
import { missingCleanoutFindings, proposeCleanouts, type CleanoutAnswer } from "../src";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";

class TestBuilding extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

const IN = 25.4;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };

function answer(m: ModelState, ids: readonly string[], spacingFt?: number): CleanoutAnswer {
  const a = proposeCleanouts(m, { roomIds: ids, ...(spacingFt ? { options: { spacingFt } } : {}) });
  if ("refused" in a) throw new Error(a.refused);
  return a;
}

const sanSegs = (m: ModelState): RunSegment[] => elementsOfKind(m.elements, "run_segment").filter((s) => s.systemId === SAN.id);
const horizontal = (s: RunSegment) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) >= Math.abs(s.end.z - s.start.z);
const lengthFt = (s: RunSegment) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y, s.end.z - s.start.z) / FT;

describe("cleanout proposer and the cleanout check agree", () => {
  it("proposes on every drain line it is given, not only the first (a 59 ft 3\" drain gets its 50 ft cleanout)", () => {
    const b = new TestBuilding();
    // A short 4" branch (its id sorts first) and a separate 59 ft 3" drain in the same system.
    b.ok({ type: "route_run", idPrefix: "a-branch", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: 0, system: SAN, points: [{ x: 0, y: 0 }, { x: 15 * FT, y: 0 }] });
    b.ok({ type: "route_run", idPrefix: "b-drain", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 0, system: SAN, points: [{ x: 0, y: 10 * FT }, { x: 59 * FT, y: 10 * FT }] });
    const segs = sanSegs(b.head).sort((x, y) => x.id.localeCompare(y.id));
    const drain = segs.find((s) => lengthFt(s) > 50);
    expect(drain).toBeDefined();

    // The check flags the drain's spacing.
    const flagged = missingCleanoutFindings(b.head.elements, asElementId(SAN.id));
    expect(flagged.filter((f) => f.reason === "spacing").map((f) => f.elementId)).toEqual([drain?.id]);

    const a = answer(b.head, segs.map((s) => s.id), 50);
    const onDrain = a.ghosts.filter((g) => g.segmentId === drain?.id);
    expect(onDrain.map((g) => g.spot)).toContain("spacing");
    // The 15 ft branch still gets its upper-end cleanout, as before.
    expect(a.ghosts.some((g) => g.segmentId !== drain?.id && g.spot === "upper_end")).toBe(true);
  });

  it("the check reads a stack drawn in pieces as one stack, with its base at the lowest piece", () => {
    const b = new TestBuilding();
    // A 14 ft stack drawn as a 10 ft piece and a 4 ft one (the kernel splits it at the floor; the lower pieces are each under the 6 ft the check took a stack to need), turning into a 30 ft drain.
    b.ok({ type: "route_run", idPrefix: "stack-up", levelId: "lvl-1", domain: "pipe", size: PVC(4), elevationMm: 12 * FT, system: SAN, points: [{ x: 0, y: 0, elevationMm: 12 * FT }, { x: 0, y: 0, elevationMm: 2 * FT }] });
    const upper = sanSegs(b.head)[0] as RunSegment;
    b.ok({
      type: "route_run",
      idPrefix: "stack-low",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(4),
      elevationMm: -2 * FT,
      system: SAN,
      from: { kind: "run_end", elementId: upper.id, port: "end" },
      points: [{ x: 0, y: 0 }, { x: 30 * FT, y: 0 }],
    });
    const segs = sanSegs(b.head);
    expect(segs.filter((s) => !horizontal(s)).length).toBeGreaterThanOrEqual(2);

    const bases = missingCleanoutFindings(b.head.elements, asElementId(SAN.id)).filter((f) => f.reason === "stack_base");
    expect(bases).toHaveLength(1);
    expect(Math.round(bases[0]?.at.z ?? 0)).toBeLessThan(-2 * FT + 300);

    // The proposer's cleanout at the drain's upper end is at the stack's base, so it answers the check.
    const a = answer(b.head, segs.filter(horizontal).map((s) => s.id));
    expect(a.ghosts.map((g) => g.spot)).toContain("upper_end");
  });
});
