/**
 * @jest-environment node
 *
 * set_part_type: swap a placed part's product (a submittal, value
 * engineering) and keep everything else. Before it, the only way was to
 * delete the part and place it again under the same id, which cuts its
 * circuit. Fails before the change: the command doesn't exist.
 */
import { validateModel, type PartInstance, type PartTypeDefinition, type ServiceLink } from "../src";
import { Building, TYPES, referenceDistribution } from "./fixtures/electrical-building";

function part(b: Building, id: string): PartInstance {
  const el = b.el(id);
  if (el.kind !== "part") throw new Error(`${id} is not a part`);
  return el;
}

function link(b: Building, id: string): ServiceLink {
  const el = b.el(id);
  if (el.kind !== "service_link") throw new Error(`${id} is not a link`);
  return el;
}

/** A blank cover plate: the same box, no connector at all. */
const BLANK_PLATE: PartTypeDefinition = { ...TYPES.receptacle, familyName: "Blank plate", typeName: "Blank plate", connectors: [] };
/** A GFCI receptacle: another product with the same power connector. */
const GFCI: PartTypeDefinition = { ...TYPES.receptacle, familyName: "Receptacle, GFCI", typeName: "GFCI duplex" };

/** The reference distribution with receptacles R-1 and R-2 on circuit L1-1. */
function circuited(): Building {
  const b = referenceDistribution();
  b.place("r1", "receptacle", { voltage: 120, load_va: 180 }, "R-1");
  b.place("r2", "receptacle", { voltage: 120, load_va: 180 }, "R-2");
  b.ok({ type: "create_service_link", linkId: "c-1", sourceId: "l1", members: [{ elementId: "r1" }, { elementId: "r2" }] });
  return b;
}

describe("set_part_type keeps the part's id, placement and links", () => {
  it("swaps a circuited receptacle for another product and its power link survives", () => {
    const b = circuited();
    const before = part(b, "r1");
    b.ok({ type: "set_part_type", ids: ["r1"], typeId: "type-gfci", partType: GFCI });
    const after = part(b, "r1");
    expect(after.typeId).toBe("type-gfci");
    expect(after).toMatchObject({ id: "r1", mark: "R-1", levelId: before.levelId, position: before.position, offsetMm: before.offsetMm, rotationDeg: before.rotationDeg, values: before.values });
    expect(after.served).toEqual({ power: "c-1" });
    expect(link(b, "c-1").members).toEqual([
      { elementId: "r1", connector: "power" },
      { elementId: "r2", connector: "power" },
    ]);
    expect(validateModel(b.head)).toEqual([]);
  });

  it("refuses a type without the connector the link uses, and changes nothing", () => {
    const b = circuited();
    const revision = b.head.revision;
    expect(b.refused({ type: "set_part_type", ids: ["r1"], typeId: "type-blank", partType: BLANK_PLATE })).toBe(
      "Blank plate has no electrical connector power, so R-1 would come off L1-1; take it off that link first or pick a type with that connector",
    );
    expect(b.head.revision).toBe(revision);
    expect(part(b, "r1").typeId).toBe("type-receptacle");
  });

  it("swaps a part with no links to a type without connectors", () => {
    const b = circuited();
    b.place("r3", "receptacle", { voltage: 120, load_va: 180 }, "R-3");
    b.ok({ type: "set_part_type", ids: ["r3"], typeId: "type-blank", partType: BLANK_PLATE });
    expect(part(b, "r3").typeId).toBe("type-blank");
    b.valid();
  });

  it("keeps what a source feeds when the new type can still feed it, and refuses one that can't", () => {
    const b = circuited();
    b.ok({ type: "set_part_type", ids: ["l1"], typeId: "type-panel208b", partType: { ...TYPES.panel208, typeName: "400A 208Y/120V 42 circuit", typeValues: { ...TYPES.panel208.typeValues, bus_rating: 400 } } });
    expect(part(b, "l1").feeds).toEqual(["c-1"]);
    expect(part(b, "l1").served).toEqual({ feeder: "f-l1" });
    expect(link(b, "c-1").source).toMatchObject({ elementId: "l1", port: "bus" });
    b.valid();
    // A transformer fed on the same connector feeds from its secondary, not a bus: L1's circuit can't stay on it.
    const fedLikeAPanel: PartTypeDefinition = { ...TYPES.transformer, typeName: "Transformer fed at the feeder", connectors: TYPES.transformer.connectors.map((c) => ({ ...c, id: "feeder" })) };
    expect(b.refused({ type: "set_part_type", ids: ["l1"], typeId: "type-xfmr-l1", partType: fedLikeAPanel })).toMatch(/^Transformer fed at the feeder can't feed L1-1 the way l1 does now/);
  });

  it("says what to send when the type isn't in the model, and when nothing would change", () => {
    const b = circuited();
    expect(b.refused({ type: "set_part_type", ids: ["r1"], typeId: "type-nowhere" })).toBe("Part type type-nowhere isn't in this model yet; send its definition with the change to add it");
    expect(b.refused({ type: "set_part_type", ids: ["r1"], typeId: "type-receptacle" })).toBe("That part is already 1-pole load");
  });

  it("is undone in one step", () => {
    const b = circuited();
    const change = b.ok({ type: "set_part_type", ids: ["r1", "r2"], typeId: "type-gfci", partType: GFCI });
    b.ok({ type: "undo", revision: change.revision });
    expect(part(b, "r1").typeId).toBe("type-receptacle");
    expect(part(b, "r2").served).toEqual({ power: "c-1" });
    b.valid();
  });
});
