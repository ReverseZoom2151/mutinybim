/**
 * @jest-environment node
 *
 * Every lint geometry branch reads the level an element was placed on (its
 * placement's level id) first, and the level its partition names only when
 * it has no level of its own: the same rule `placedFloor` gives slabs.
 */
import { withUpgradePolicy, type BimElement } from "@permitzip/bim-kernel";
import { elementShape } from "../src";
import { IndexState } from "../src/index-state";
import { config, engineFor, FT, Model, SUPPLY } from "./fixtures";

const EVERYWHERE = { min: { x: -1e7, y: -1e7, z: -1e7 }, max: { x: 1e7, y: 1e7, z: 1e7 } };
const SQUARE = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 4000 }, { x: 0, y: 4000 }];

/** A model with a level at +3,000 mm and a steel column drawn on it with create_element alone. */
function withColumn(): Model {
  const m = new Model();
  withUpgradePolicy(
    () => true,
    () => {
      m.ok({ type: "create_level", levelId: "lvl-3", name: "Level 3", elevationMm: 3000 });
      m.ok({ type: "create_element", elementId: "col", levelId: "lvl-3", kind: "column", material: "steel", placement: { kind: "point", position: { x: 10 * FT, y: 5 * FT } }, size: { widthMm: 400, depthMm: 400, heightMm: 2800 } });
    },
  );
  return m;
}

/** The same record with a partition naming a level this model doesn't have (an imported or traced record). */
function namingNowhere<T extends BimElement>(el: T): T {
  return { ...el, partition: { level: "Nowhere", zone: "Z1", discipline: "architecture" } } as T;
}

function room(levelId: string, partitionLevel: string): BimElement {
  return {
    id: "rm",
    kind: "room",
    version: 1,
    authoredRev: {},
    number: "101",
    name: "Office",
    outline: SQUARE,
    areaSqM: 16,
    partition: { level: partitionLevel, zone: "Z1", discipline: "architecture" },
    placement: { kind: "area", levelId, outline: SQUARE },
  } as unknown as BimElement;
}

const roomSurface = (state: IndexState) =>
  state.surfaceGrid
    .query(EVERYWHERE)
    .map((slot) => state.surfaceAt(slot))
    .filter((s) => s?.key === "rm")
    .map((s) => ({ bottom: s?.bottom }));

describe("lint reads the placement level on every branch", () => {
  it("a column made by create_element on a +3,000 mm level clashes with a duct through it there", () => {
    const m = withColumn();
    m.ok({ type: "route_run", idPrefix: "sa", levelId: "lvl-3", domain: "duct", size: { shape: "rect", width: 300, height: 300 }, elevationMm: 1500, system: SUPPLY, points: [{ x: 5 * FT, y: 5 * FT }, { x: 15 * FT, y: 5 * FT }] });
    const hits = engineFor(m.head).check({ config: config() }).filter((f) => f.rule === "clash-hard");
    expect(hits.map((f) => f.elementIds)).toEqual([["col", "sa-s1"]]);
  });

  it("a column's level id wins over a partition naming a level the model doesn't have", () => {
    const m = withColumn();
    const col = namingNowhere(m.head.elements.col!);
    const shape = elementShape(m.head.elements, col, (name) => (name === "Level 3" ? 3000 : null));
    expect(shape?.box.min.z).toBe(3000);
    // No assumed layer: the column is compared in height with everything, as its level gives its height.
    expect(shape?.layer).toBeUndefined();
  });

  it("a room is a floor on the level it was placed on, not the level its partition names", () => {
    const m = withColumn();
    m.put(room("lvl-3", "Nowhere"));
    const state = new IndexState(m.head.elements);
    state.buildAll();
    expect(roomSurface(state)).toEqual([{ bottom: 3000 }]);
  });

  it("raising the level moves a room placed on it in the running index", () => {
    const m = withColumn();
    m.put(room("lvl-3", "Nowhere"));
    const state = new IndexState(m.head.elements);
    state.buildAll();
    m.ok({ type: "update_level", levelId: "lvl-3", elevationMm: 6000 });
    state.apply(m.head.elements, ["lvl-3"]);
    expect(roomSurface(state)).toEqual([{ bottom: 6000 }]);
  });
});
