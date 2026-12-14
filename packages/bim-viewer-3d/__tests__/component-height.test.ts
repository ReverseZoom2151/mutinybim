/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { MM } from "../src/coords";
import { elementSolids } from "../src/native-geometry";

installFirstPartyAddOns();

it("shows a raised footing downward and the embedded post upward from their respective offsets", () => {
  const m = twoLevels("viewer-support");
  const point = { kind: "point", position: { x: 1000, y: 2000 } };
  m.ok({ type: "create_element", elementId: "pad", kind: "component", category: "footing", classId: "struct.footing_pad", levelId: "L1", placement: point, baseOffsetMm: 125, size: { widthMm: 610, depthMm: 610, heightMm: 1675 } });
  m.ok({ type: "create_element", elementId: "post", kind: "component", category: "bollard", levelId: "L1", placement: point, baseOffsetMm: -300, size: { widthMm: 168, depthMm: 168, heightMm: 1525 }, support: { elementId: "pad", embedMm: 425 } });
  const ends = (id: string) => {
    const el = m.head.elements[id];
    if (!el) throw new Error(id);
    const solid = elementSolids(el, undefined, m.head)[0];
    if (!solid) throw new Error("Missing " + id);
    return [-1, 1].map(side => Math.round((solid.center[1] + side * solid.size[1] / 2) / MM));
  };
  expect(ends("pad")).toEqual([-1550, 125]);
  expect(ends("post")).toEqual([-300, 1225]);
});
