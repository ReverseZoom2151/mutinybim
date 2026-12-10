/**
 * @jest-environment node
 *
 * Idea 269: one diffuser type for every layout, its neck where each placed copy says. A connector's position is a
 * dimension like any other, so it can name an instance parameter: two copies of one type with different values
 * put their connectors in different places, and a run joins each where it is.
 */
import { DEFAULT_SETTINGS, executeCommand, partTypeIssues, placedConnectors, worldConnector, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { parts, units } from "../src";

function commit(model: ModelState, command: Command): ModelState {
  const res = executeCommand(model, command);
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

function diffuser() {
  const b = parts.part("Slot diffuser", { type: "Any neck", category: "air_terminal" });
  b.box({ length: units.mm(1200), width: units.mm(150), height: units.mm(100) });
  b.instanceParam("neck_x", { label: "Neck along the slot", kind: "number", unit: "mm", default: 0 });
  b.connectorAt({ id: "neck", label: "Neck", domain: "duct", systemKind: "supply_air", shape: "round", diameter: units.mm(200), at: [{ param: "neck_x" }, units.mm(0), units.mm(100)], facing: "top" });
  return b.build();
}

describe("connector positions that vary per instance (idea 269)", () => {
  it("a connector at an instance parameter is a valid part type", () => {
    const def = diffuser();
    expect(def.connectors[0]?.position[0]).toEqual({ param: "neck_x" });
    expect(partTypeIssues(def)).toEqual([]);
  });

  it("two placed copies of one type put the neck where each says", () => {
    let m: ModelState = { modelId: "instance-connector", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    m = commit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
    m = commit(m, { type: "save_part_types", types: [{ typeId: "acme.slot", definition: diffuser() }] });
    m = commit(m, { type: "place_part", partId: "d1", typeId: "acme.slot", levelId: "L1", position: { x: 0, y: 0 }, values: { neck_x: -400 } });
    m = commit(m, { type: "place_part", partId: "d2", typeId: "acme.slot", levelId: "L1", position: { x: 0, y: 2000 }, values: { neck_x: 350 } });
    const type = m.elements["acme.slot"];
    if (type?.kind !== "part_type") throw new Error("type not saved");
    const neck = (id: string) => {
      const part = m.elements[id];
      if (part?.kind !== "part") throw new Error(`${id} not placed`);
      const c = placedConnectors(type, part).find((x) => x.id === "neck");
      if (!c) throw new Error("no neck");
      return worldConnector(part, c).position;
    };
    expect(neck("d1").x).toBeCloseTo(-400, 6);
    expect(neck("d2").x).toBeCloseTo(350, 6);
    // Changing the value on the part moves its connector; the type is untouched.
    m = commit(m, { type: "set_parameters", id: "d1", scope: "instance", values: { neck_x: 100 } });
    expect(neck("d1").x).toBeCloseTo(100, 6);
    expect(neck("d2").x).toBeCloseTo(350, 6);
  });
});
