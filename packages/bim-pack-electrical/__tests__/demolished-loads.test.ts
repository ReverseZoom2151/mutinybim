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
});
