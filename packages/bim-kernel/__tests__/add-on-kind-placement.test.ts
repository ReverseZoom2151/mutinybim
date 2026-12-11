/**
 * @jest-environment node
 *
 * Idea #254 from Mike's idea bank: a later step can change an element an
 * add-on made. `set_element_placement` on a stair was refused ("types,
 * placements and locks are for walls, …"), so the only fix for a stair drawn
 * with the wrong run was delete and create under the same id. It now places
 * the record again through the kind's own `create.make`, so the add-on's
 * rules check the move as they check a new stair, and the id stays.
 */
import { asStair, stairGeometry } from "@permitzip/bim-pack-architecture";
import { element, twoLevels } from "./a13a-fixtures";

const line = (start: { x: number; y: number }, end: { x: number; y: number }) => ({ kind: "line" as const, levelId: "L1", start, end, startOffsetMm: 0, endOffsetMm: 0, lateral: "center" as const, vertical: "bottom" as const });

function withStair() {
  const m = twoLevels();
  m.ok({ type: "create_element", elementId: "repro-stair", kind: "architecture.stair", levelId: "L1", size: { widthMm: 1200 }, values: { "architecture.risers": 24 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6160, y: 0 } } });
  return m;
}

describe("set_element_placement on an add-on kind", () => {
  it("moves a stair through the add-on's own rules, keeping its id, width and values", () => {
    const m = withStair();
    const before = element(m.head, "repro-stair");
    m.ok({ type: "set_element_placement", elementId: "repro-stair", placement: line({ x: 1000, y: 2000 }, { x: 1000, y: 8440 }) });
    const after = element(m.head, "repro-stair");
    const stair = asStair(after);
    expect(stair).toMatchObject({ id: "repro-stair", start: { x: 1000, y: 2000 }, end: { x: 1000, y: 8440 }, widthMm: 1200, risers: 24 });
    expect(after.version).toBeGreaterThan(before.version);
    expect(stair && stairGeometry(stair, m.head.elements)?.risers).toBe(24);
  });

  it("runs the add-on's checks: a run too short for its treads is stretched as on create", () => {
    const m = withStair();
    m.ok({ type: "set_element_placement", elementId: "repro-stair", placement: line({ x: 0, y: 0 }, { x: 2000, y: 0 }) });
    const stair = asStair(element(m.head, "repro-stair"));
    const g = stair && stairGeometry(stair, m.head.elements);
    expect(g?.treadMm).toBeGreaterThanOrEqual(240);
    expect(stair?.end.x).toBeGreaterThan(2000);
  });

  it("refuses what the add-on does not take, in words", () => {
    const m = withStair();
    expect(m.refused({ type: "set_element_placement", elementId: "repro-stair", placement: { kind: "area", levelId: "L1", outline: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], offsetMm: 0, vertical: "bottom" } })).toBe("A stair is placed as a line, not an area");
    expect(m.refused({ type: "set_element_placement", elementId: "repro-stair", placement: line({ x: 0, y: 0 }, { x: 6160, y: 0 }), heightMm: 3000 })).toBe(
      "A stair's height, offsets and slope are set by the add-on that defines it; give only its level and plan points here",
    );
    expect(m.refused({ type: "set_element_placement", elementId: "repro-stair", placement: { ...line({ x: 0, y: 0 }, { x: 6160, y: 0 }), levelId: "L2" } })).toMatch(/rises to the level above/);
    expect(asStair(element(m.head, "repro-stair"))?.end).toEqual({ x: 6160, y: 0 });
  });
});
