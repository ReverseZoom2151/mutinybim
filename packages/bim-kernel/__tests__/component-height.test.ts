/**
 * @jest-environment node
 *
 * A component keeps the height it is given (Mike's idea bank #257). A
 * bollard's 1525 mm pipe or a footing's 1675 mm depth was accepted on
 * `size.heightMm` and then dropped, so the figure survived only as a text
 * value and every 3D export drew the same 900 mm box.
 *
 * Fails on the previous code: the component stored no height, a type's
 * stated height did not carry over, and the exported body was 900 mm tall.
 */
import { asElementId, type Component } from "../src";
import { extractExportScene } from "../src/formats";
import { element, twoLevels, type Log } from "./a13a-fixtures";

const AT = { kind: "point", position: { x: 2000, y: 1000 } } as const;

const component = (m: Log, id: string): Component => {
  const el = element(m.head, id);
  if (el.kind !== "component") throw new Error(`${id} is a ${el.kind}`);
  return el;
};

const bodyHeight = (m: Log, id: string): number => {
  const scene = extractExportScene(m.head, { kind: "elements", ids: [asElementId(id)] });
  const zs: number[] = [];
  for (const node of scene.nodes) for (let i = 2; i < node.positions.length; i += 3) zs.push(node.positions[i] ?? 0);
  return Math.round(Math.max(...zs) - Math.min(...zs));
};

describe("a component keeps its height", () => {
  it("stores the height it is drawn with, and the exported body is that tall", () => {
    const m = twoLevels("component-height");
    m.ok({ type: "create_element", elementId: "bollard", kind: "component", levelId: "L1", placement: AT, label: "Bollard", size: { widthMm: 168, depthMm: 168, heightMm: 1525 } });
    expect(component(m, "bollard").heightMm).toBe(1525);
    expect(bodyHeight(m, "bollard")).toBe(1525);
  });

  it("leaves the height out when none is given, and the body keeps its usual height", () => {
    const m = twoLevels("component-no-height");
    m.ok({ type: "create_element", elementId: "desk", kind: "component", levelId: "L1", placement: AT, size: { widthMm: 1200, depthMm: 600 } });
    expect("heightMm" in component(m, "desk")).toBe(false);
    expect(bodyHeight(m, "desk")).toBe(900);
  });

  it("takes a type's stated height when drawn, and the new type's height when retyped", () => {
    const m = twoLevels("component-type-height");
    m.ok({ type: "create_element_type", typeId: "zz.type.bollard", name: "Bollard 6 in", forKinds: ["component"], size: { widthMm: 168, depthMm: 168, heightMm: 1525 } });
    m.ok({ type: "create_element_type", typeId: "zz.type.footing", name: "Bollard footing", forKinds: ["component"], size: { widthMm: 610, depthMm: 610, heightMm: 1675 } });
    m.ok({ type: "create_element", elementId: "c", kind: "component", levelId: "L1", placement: AT, typeId: "zz.type.bollard" });
    expect(component(m, "c").heightMm).toBe(1525);
    m.ok({ type: "set_element_type", elementIds: ["c"], typeId: "zz.type.footing" });
    expect({ size: component(m, "c").size, heightMm: component(m, "c").heightMm }).toEqual({ size: { x: 610, y: 610 }, heightMm: 1675 });
  });
});
