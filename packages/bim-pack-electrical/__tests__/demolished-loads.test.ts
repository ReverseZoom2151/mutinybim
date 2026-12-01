/**
 * @jest-environment node
 *
 * A device demolished on a renovation is gone once the work is done, so it
 * adds nothing to its circuit's or panel's load (issue #276). The circuit
 * still lists it, marked demolished, so the schedule can say what came out.
 * "Demolished" is the model's own phase field (`demolish_elements`), read
 * through the organization's `phaseDemolishedOf`.
 *
 * On the old code the load engine and the phase-balance reads added every
 * member: demolishing two receptacles left the panel's load unchanged, and
 * adding two new ones put it 360 VA up on a remodel that is net zero.
 */
import type { Command } from "@permitzip/bim-kernel";
import { CONNECTED_LOAD_ONLY, ElectricalLoadEngine, phaseState, type ElectricalNodeReport } from "@permitzip/bim-pack-electrical";
import { Building, referenceDistribution } from "../../bim-kernel/__tests__/fixtures/electrical-building";

function remodel(): Building {
  const b = referenceDistribution();
  const ids = ["r0", "r1", "r2"].map((id) => b.place(id, "receptacle", { voltage: 120, load_va: 180 }));
  b.ok({ type: "create_service_link", linkId: "c0", sourceId: "l1", positions: [1], members: ids.map((elementId) => ({ elementId })), description: "Living room receptacles" });
  b.ok({ type: "set_element_phases", ids, phaseCreated: "phase-existing" });
  return b;
}

function report(engine: ElectricalLoadEngine, b: Building): ElectricalNodeReport {
  const r = engine.report(b.head, "l1");
  if (!r) throw new Error("no report for L1");
  return r;
}

describe("demolished devices carry no load", () => {
  it("demolishing two receptacles takes their load off the circuit and the panel, and two new ones put it back", () => {
    const b = remodel();
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const before = report(engine, b);
    expect(before.connectedVa).toBeCloseTo(540, 6);

    b.ok({ type: "demolish_elements", ids: ["r0", "r1"], phaseId: "phase-new" });
    const after = report(engine, b);
    expect(after.connectedVa).toBeCloseTo(180, 6);
    expect(after.demand.demandVa).toBeCloseTo(180, 6);
    expect(after.perPhase[0]?.va).toBeCloseTo(180, 6);
    const circuit = after.links.find((l) => l.linkId === "c0");
    expect(circuit?.inventory.va).toBeCloseTo(180, 6);
    // Still listed, marked demolished, with the load it had.
    expect(circuit?.members.map((m) => [m.elementId, m.va, m.demolished === true])).toEqual([
      ["r0", 180, true],
      ["r1", 180, true],
      ["r2", 180, false],
    ]);
    // A demolished member is not a load someone forgot to give a value.
    expect(after.findings.filter((f) => f.kind === "no_load")).toEqual([]);

    ["n0", "n1"].forEach((id) => b.place(id, "receptacle", { voltage: 120, load_va: 180 }));
    b.ok({ type: "add_link_members", linkId: "c0", members: [{ elementId: "n0" }, { elementId: "n1" }] });
    expect(report(engine, b).connectedVa).toBeCloseTo(540, 6);
    // A fresh engine (no cache) agrees.
    expect(report(new ElectricalLoadEngine(CONNECTED_LOAD_ONLY), b).connectedVa).toBeCloseTo(540, 6);
  });

  it("phase balance leaves demolished devices out", () => {
    const b = remodel();
    expect(phaseState(b.head.elements, "l1")?.va[0]).toBeCloseTo(540, 6);
    b.ok({ type: "demolish_elements", ids: ["r0"], phaseId: "phase-new" });
    expect(phaseState(b.head.elements, "l1")?.va[0]).toBeCloseTo(360, 6);
  });

  it("undemolishing a device counts it again", () => {
    const b = remodel();
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    b.ok({ type: "demolish_elements", ids: ["r0"], phaseId: "phase-new" });
    expect(report(engine, b).connectedVa).toBeCloseTo(360, 6);
    b.ok({ type: "undemolish_elements", ids: ["r0"] });
    expect(report(engine, b).connectedVa).toBeCloseTo(540, 6);
  });

  /**
   * A 5,000 VA lighting estimate on the Kitchen names L1, and a 1,000 VA
   * light inside it is on a circuit of L1 with its own load naming L1: the
   * circuit counts the light, the estimate what is left (4,000 VA). Once the
   * light is demolished the circuit counts nothing, so the estimate must count
   * all of its 5,000 VA. On the old code the demolished light still covered
   * 1,000 VA of the estimate and L1 read 4,000 VA.
   */
  function kitchen(): Building {
    const b = referenceDistribution();
    b.ok({ type: "create_space", spaces: [{ spaceId: "sp-kitchen", number: "101", name: "Kitchen", levelId: "lvl-1", outline: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 10000 }, { x: 0, y: 10000 }] }] } as Command);
    b.ok({ type: "save_connection_type", entry: { designator: "E-LTG", loadClass: "lighting", description: "Lighting" } });
    b.ok({ type: "create_load", loads: [{ id: "est-ltg", anchor: { kind: "space", id: "sp-kitchen" }, connectionType: "E-LTG", values: { va: 5000 }, servedBy: "l1" }] } as Command);
    b.place("lt-1", "light", { voltage: 120, load_va: 1000, load_class: "lighting" }, "LT-1", { x: 5000, y: 5000 });
    b.ok({ type: "create_load", loads: [{ id: "dev-lt-1", anchor: { kind: "part", partId: "lt-1" }, connectionType: "E-LTG", values: { va: 1000 }, servedBy: "l1" }] } as Command);
    b.ok({ type: "create_service_link", linkId: "c-lt", sourceId: "l1", positions: [1], members: [{ elementId: "lt-1" }], description: "Kitchen lighting" });
    b.ok({ type: "set_element_phases", ids: ["lt-1"], phaseCreated: "phase-existing" });
    return b;
  }

  it("a demolished light inside a lighting estimate no longer covers part of it: the estimate counts in full", () => {
    const b = kitchen();
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    const before = report(engine, b);
    expect(before.links.find((l) => l.linkId === "c-lt")?.inventory.va).toBeCloseTo(1000, 6);
    expect(before.connectedVa).toBeCloseTo(5000, 6);

    b.ok({ type: "demolish_elements", ids: ["lt-1"], phaseId: "phase-new" });
    const after = report(engine, b);
    expect(after.links.find((l) => l.linkId === "c-lt")?.inventory.va).toBeCloseTo(0, 6);
    expect(after.connectedVa).toBeCloseTo(5000, 6);
    // A fresh engine (no cache) agrees.
    expect(report(new ElectricalLoadEngine(CONNECTED_LOAD_ONLY), b).connectedVa).toBeCloseTo(5000, 6);

    b.ok({ type: "undemolish_elements", ids: ["lt-1"] });
    expect(report(engine, b).connectedVa).toBeCloseTo(5000, 6);
  });

  it("a demolished device whose load names the panel but is on no circuit adds nothing", () => {
    const b = kitchen();
    b.place("rtu", "light", { voltage: 120, load_va: 2000 }, "RTU-1", { x: 20000, y: 20000 });
    b.ok({ type: "create_load", loads: [{ id: "dev-rtu", anchor: { kind: "part", partId: "rtu" }, values: { va: 2000 }, servedBy: "l1" }] } as Command);
    b.ok({ type: "set_element_phases", ids: ["rtu"], phaseCreated: "phase-existing" });
    const engine = new ElectricalLoadEngine(CONNECTED_LOAD_ONLY);
    expect(report(engine, b).connectedVa).toBeCloseTo(7000, 6);
    b.ok({ type: "demolish_elements", ids: ["rtu"], phaseId: "phase-new" });
    expect(report(engine, b).connectedVa).toBeCloseTo(5000, 6);
  });
});
