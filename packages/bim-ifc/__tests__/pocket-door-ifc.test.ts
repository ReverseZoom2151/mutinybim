/**
 * @jest-environment node
 *
 * A pocket door in IFC. IFC 4.3 has no pocket operation, so the door keeps
 * its sliding operation (SLIDING_TO_LEFT, a real member of
 * IfcDoorTypeOperationEnum) and the pocket goes beside it as the boolean
 * `Pocket` in the MutinyBIM_Architecture property set. Fails before the
 * change: the architecture add-on had no pocket parameter to write.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DOOR_OPERATION_KEY, DOOR_POCKET_KEY } from "@permitzip/bim-pack-architecture";
import { importIfc } from "../src";
import { hostModel } from "./i9-fixtures";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exported, ofType, ref, refs, text } from "./a13a-ifc-support";

beforeAll(() => installFirstPartyAddOns());

describe("a pocket door in IFC", () => {
  it("is a sliding IfcDoor with Pocket = true in its MutinyBIM_Architecture property set", () => {
    const m = twoLevels("pocket-ifc");
    m.ok({ type: "create_element", elementId: "w1", levelId: "L1", kind: "wall", size: { thicknessMm: 150, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } });
    m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", mark: "D1", hostId: "w1", s: 3000, side: 1, size: { widthMm: 800, heightMm: 2032 }, values: { [DOOR_OPERATION_KEY]: "SLIDING_TO_LEFT", [DOOR_POCKET_KEY]: true } });
    m.ok({ type: "create_hosted", elementId: "c1", kind: "opening", openingType: "cased_opening", mark: "C1", hostId: "w1", s: 1200, side: 1, size: { widthMm: 900, heightMm: 2032 } });
    const { file, text: step } = exported(m.head);

    const doors = ofType(file, "IFCDOOR");
    expect(doors).toHaveLength(1);
    const door = doors[0]!;
    expect(step).toMatch(/IFCDOOR\([^;]*\.SLIDING_TO_LEFT\./);

    const pocket = ofType(file, "IFCPROPERTYSINGLEVALUE").find((p) => text(p, 0) === "Pocket");
    expect(pocket).toBeDefined();
    expect(step).toMatch(new RegExp(`#${pocket!.id}=IFCPROPERTYSINGLEVALUE\\('Pocket',\\$,IFCBOOLEAN\\(\\.T\\.\\)`));
    const pset = ofType(file, "IFCPROPERTYSET").find((p) => text(p, 2) === "MutinyBIM_Architecture" && refs(p, 4).includes(pocket!.id));
    expect(pset).toBeDefined();
    const rel = ofType(file, "IFCRELDEFINESBYPROPERTIES").find((r) => ref(r, 5) === pset!.id);
    expect(rel && refs(rel, 4)).toContain(door.id);

    // The cased opening beside it is no door: it has no leaf, so no operation and no pocket.
    expect(ofType(file, "IFCOPENINGELEMENT")).toHaveLength(2);
    const casing = ofType(file, "IFCBUILDINGELEMENTPROXY").find(p => text(p, 2) === "C1");
    expect(casing).toBeDefined();
    const parts = (product: typeof door) => {
      const representation = file.entities.get(ref(product, 6))!;
      return refs(file.entities.get(refs(representation, 2)[0]!)!, 3);
    };
    expect(parts(casing!)).toHaveLength(3); // jambs and head only
    expect(parts(door)).toHaveLength(4); // plus one leaf
    const plan = importIfc(step, {
      model: hostModel(), referenceId: "ref", sourceKey: "test", sourceId: "v1", label: "Pocket", disciplines: ["architecture"],
    });
    const incoming = plan.records.filter(row => row.kind === "opening");
    expect(incoming).toHaveLength(1);
    expect(incoming[0]?.values).toMatchObject({ [DOOR_POCKET_KEY]: true, [DOOR_OPERATION_KEY]: "SLIDING_TO_LEFT" });
  });
});
