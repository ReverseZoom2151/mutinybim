/** @jest-environment node */
import { fittingFamily, validateModel, type RunSize } from "../src";
import { FT, IN, K15Model, PVC, SAN } from "./k15-fixtures";

function iron(n: number): RunSize {
  return { shape: "pipe", material: "cast_iron", nominalMm: n * IN, spec: "no_hub" };
}
const transition = { family: "dwv.transition_coupling" };
describe("fittings follow the new product's joint when a stretch changes material", () => {
  it.each([2, 3, 4])("keeps a %i inch sweep connected and reversible", (n) => {
    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "tail", levelId: "lvl-1", domain: "pipe", size: iron(n), system: SAN, elevationMm: 1000,
      points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 430 }, { x: 800, y: 0, elevationMm: 430 }] });
    const elbow = m.fits()[0]!;
    expect(elbow.params?.joint).toBe("no_hub");
    m.ok({ type: "swap_fitting", fittingId: elbow.id, family: elbow.family!, params: { r_over_d: 2.8 } });
    const resize = (size: RunSize, segmentIds: string[]) => m.ok({ type: "resize_stretch", idPrefix: "target", segmentIds, size, transition });
    resize(PVC(n), ["tail-s1", "tail-s2"]);
    expect(m.el(elbow.id)).toMatchObject({ family: elbow.family, params: { joint: "solvent_weld", r_over_d: 2.8 }, position: elbow.position });
    expect(validateModel(m.head)).toEqual([]);
    resize(iron(n), ["tail-s2", "tail-s1"]);
    expect(m.el(elbow.id)).toMatchObject({ family: elbow.family, params: { joint: "no_hub" }, ports: elbow.ports });
    expect(validateModel(m.head)).toEqual([]);
  });

  it("never substitutes an ordinary bend for a trapped turn", () => {
    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "tail", levelId: "lvl-1", domain: "pipe", size: PVC(2), system: SAN, elevationMm: 1000,
      points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 430 }, { x: 800, y: 0, elevationMm: 430 }] });
    const turn = m.fits()[0]!;
    m.ok({ type: "swap_fitting", fittingId: turn.id, family: "dwv.fixture_p_trap" });
    const before = m.head;
    const result = m.submit({ type: "resize_stretch", idPrefix: "target", segmentIds: ["tail-s1", "tail-s2"], size: iron(2), transition });
    // Packs may supply an equivalent family. With no match the edit must be atomic.
    if (!result.ok) {
      expect(result.error.message).toMatch(/trap/i);
      expect(m.head).toBe(before);
    }
    expect(fittingFamily(m.fits()[0]!.family!)?.pipe?.form).toBe("trap");
    expect(validateModel(m.head)).toEqual([]);
  });

  it("updates a cleanout with no ports from the host pipe", () => {
    const m = new K15Model();
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: iron(4), system: SAN, elevationMm: 1000, points: [{ x: 0, y: 0 }, { x: 24 * FT, y: 0 }] });
    m.ok({ type: "place_run_accessory", accessoryId: "cleanout", segmentId: "main-s1", atMm: 10 * FT, family: "dwv.cleanout_tee" });
    expect(m.el("cleanout")).toMatchObject({ params: { joint: "no_hub" }, ports: [] });
    m.ok({ type: "resize_stretch", idPrefix: "target", segmentIds: ["main-s1"], size: PVC(4), transition });
    expect(m.el("cleanout")).toMatchObject({ family: "dwv.cleanout_tee", params: { joint: "solvent_weld" } });
    expect(validateModel(m.head)).toEqual([]);
  });

  it.each([false, true])("keeps the sanitary tee on its stack (branch first: %s)", (branchFirst) => {
    const m = new K15Model();
    const route = { type: "route_run", levelId: "lvl-1", domain: "pipe", system: SAN, size: iron(3) } as const;
    m.ok({ ...route, idPrefix: "stack", elevationMm: 10 * FT, points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: -2 * FT }] });
    m.ok({ ...route, idPrefix: "arm", elevationMm: 4 * FT, points: [{ x: 6 * FT, y: 0 }, { x: 0, y: 0 }], to: { kind: "run_branch", segmentId: "stack-s1" } });
    const tee = m.fits()[0]!;
    const segmentIds = ["stack-s1", "arm-s1"];
    if (branchFirst) segmentIds.reverse();
    m.ok({ type: "resize_stretch", idPrefix: "target", segmentIds, size: PVC(3), transition });
    expect(m.el(tee.id)).toMatchObject({ family: tee.family, host: tee.host, params: { joint: "solvent_weld" } });
    expect(validateModel(m.head)).toEqual([]);
  });
});
