/**
 * @jest-environment node
 *
 * Room labels that don't print over each other (idea #395). A plan put a room's label at the middle of
 * its outline's corners. For an L-shaped hall that point is outside the hall, in the notch, and when a
 * closet sits in the notch both labels printed on the same spot. Now a label whose middle is outside its
 * room, or on a label already drawn, moves to the point the room was traced from, else to the nearest
 * clear spot inside the room. The drawing check (`checkDetailView`) reports any overlap that is left.
 *
 * Synthetic fixture: a 6 m square, a 1.5 m wide L-shaped hall along two sides, a 2 m closet in the
 * corner of the notch whose middle is the hall's corner-middle.
 */
import { buildViewScene, checkDetailView, type ModelState, type Vec2 } from "../src";
import { twoLevels, type Log } from "./a13a-fixtures";

const OUTSIDE = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 6000 }, { x: 0, y: 6000 }];

function hallAndCloset(hallSeed: Vec2): Log {
  const m = twoLevels();
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: OUTSIDE, closed: true, size: { thicknessMm: 100 } });
  // The hall's inner side: an L from the east wall to the north wall.
  m.ok({ type: "create_elements", idPrefix: "h", kind: "wall", levelId: "L1", points: [{ x: 6000, y: 1500 }, { x: 1500, y: 1500 }, { x: 1500, y: 6000 }], size: { thicknessMm: 100 } });
  // The closet in the notch's corner.
  m.ok({ type: "create_elements", idPrefix: "c", kind: "wall", levelId: "L1", points: [{ x: 3500, y: 1500 }, { x: 3500, y: 3500 }, { x: 1500, y: 3500 }], size: { thicknessMm: 100 } });
  m.ok({ type: "place_space_in_walls", spaceId: "hall", levelId: "L1", seed: hallSeed, number: "101", name: "Hall" });
  m.ok({ type: "place_space_in_walls", spaceId: "closet", levelId: "L1", seed: { x: 2500, y: 2500 }, number: "102", name: "Closet" });
  m.ok({ type: "create_view", viewId: "plan", viewType: "floor_plan", name: "Level 1", props: { level: "Level 1", scale: 48 } });
  return m;
}

/** Where each room label line is drawn, in paper mm. */
function labels(model: ModelState): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  for (const p of buildViewScene(model, "plan").scene.primitives) {
    if (p.kind === "text" && ["HALL", "101", "CLOSET", "102"].includes(p.text)) out.set(p.text, p.at);
  }
  return out;
}

const roomWords = (t: string): "hall" | "closet" | null => (t === "HALL" || t === "101" ? "hall" : t === "CLOSET" || t === "102" ? "closet" : null);

/** Text overlaps the drawing check finds between the hall's label and the closet's. */
function hallOverClosetOverlaps(model: ModelState) {
  return checkDetailView(model, "plan").textOverlaps.filter((o) => {
    const a = roomWords(o.aText);
    const b = roomWords(o.bText);
    return a !== null && b !== null && a !== b;
  });
}

describe("an L-shaped hall and a closet in its notch", () => {
  it("print their labels apart, and the drawing check finds no overlap between them", () => {
    const { head } = hallAndCloset({ x: 750, y: 750 });
    const at = labels(head);
    expect([...at.keys()].sort()).toEqual(["101", "102", "CLOSET", "HALL"]);
    expect(hallOverClosetOverlaps(head)).toEqual([]);
  });

  it("the closet keeps its label at its middle; the hall's moves to the point it was traced from", () => {
    const at = labels(hallAndCloset({ x: 750, y: 750 }).head);
    const closet = at.get("CLOSET");
    const hall = at.get("HALL");
    if (!closet || !hall) throw new Error("both labels print");
    // The hall's label is now far from the closet's: at the seed in the hall's south-west corner.
    expect(Math.hypot(hall.x - closet.x, hall.y - closet.y)).toBeGreaterThan(20);
  });

  it("moving the point the hall was traced from moves its label", () => {
    const a = labels(hallAndCloset({ x: 750, y: 750 }).head).get("HALL");
    const b = labels(hallAndCloset({ x: 750, y: 4500 }).head).get("HALL");
    if (!a || !b) throw new Error("the hall's label prints");
    expect(b.x).toBeCloseTo(a.x, 3);
    expect(Math.abs(b.y - a.y)).toBeGreaterThan(50);
  });
});

describe("a plain rectangular room", () => {
  function office(seed: Vec2) {
    const m = twoLevels();
    m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }], closed: true, size: { thicknessMm: 100 } });
    m.ok({ type: "place_space_in_walls", spaceId: "office", levelId: "L1", seed, number: "201", name: "Office" });
    m.ok({ type: "create_view", viewId: "plan", viewType: "floor_plan", name: "Level 1", props: { level: "Level 1", scale: 48 } });
    const label = buildViewScene(m.head, "plan").scene.primitives.find((p) => p.kind === "text" && p.text === "OFFICE");
    return label?.kind === "text" ? label.at : undefined;
  }

  it("keeps its label at the middle, wherever it was traced from, as before", () => {
    const a = office({ x: 500, y: 500 });
    const b = office({ x: 3500, y: 2500 });
    expect(a).toBeDefined();
    expect(b).toEqual(a);
  });
});
