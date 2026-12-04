/** @jest-environment node */
import { readGltf } from "@permitzip/bim-geometry";
import { DEFAULT_SETTINGS, asElementId, asRevision, buildViewScene, type Vec2 } from "../src";
import { exportGlb, exportObj } from "../src/formats";
import { Log } from "./a13a-fixtures";

type Point3 = readonly [number, number, number];
type Triangle = readonly [Point3, Point3, Point3];
const SCALE = 50;
// Test tolerance is in model millimetres. OBJ and drawing roundoff do not
// need model snapping or construction tolerance to agree on this fixture.
const TOLERANCE_MM = 0.01;
const FULL_PLAN = { min: { x: 0, y: 0 }, max: { x: 7200, y: 2000 } };
const CROPPED_PLAN = { min: { x: 2000, y: 500 }, max: { x: 5500, y: 1300 } };
function specimen(elevationMm: number) {
  const m = new Log({ modelId: "native-view-mesh", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "create_level", levelId: "test-level", name: "Test level", elevationMm });
  m.ok({ type: "create_element", kind: "wall", elementId: "wall", levelId: "test-level", size: { thicknessMm: 200, heightMm: 2700 },
    placement: { kind: "line", start: { x: 1200, y: 800 }, end: { x: 6000, y: 800 } } });
  m.ok({ type: "set_true_north", angleDeg: 90 });
  return m.head;
}

/** Read actual Wavefront OBJ bytes, independent of the model's export scene. */
function readObjTriangles(bytes: Uint8Array): Triangle[] {
  const lines = new TextDecoder().decode(bytes).split("\n");
  expect(lines).toContain("# Up-axis: Z");
  expect(lines).toContain("# Units: millimeters");
  expect(lines.filter((line) => line.startsWith("o "))).toHaveLength(1);
  const vertices: Point3[] = [];
  const triangles: Triangle[] = [];
  for (const line of lines) {
    const [kind, ...fields] = line.trim().split(/\s+/);
    if (kind === "v") {
      const [x, y, z] = fields.map(Number);
      if (fields.length !== 3 || x === undefined || y === undefined || z === undefined || ![x, y, z].every(Number.isFinite)) {
        throw new Error("Expected a finite OBJ XYZ vertex");
      }
      vertices.push([x, y, z]);
    }
    if (kind === "f") {
      const [a, b, c] = fields.map((face) => {
        const index = Number(face.split("/")[0]);
        return Number.isInteger(index) && index > 0 ? vertices[index - 1] : undefined;
      });
      if (fields.length !== 3 || !a || !b || !c) throw new Error("Expected a triangle with valid vertex references");
      triangles.push([a, b, c]);
    }
  }
  expect(triangles.length).toBeGreaterThan(0);
  return triangles;
}

function planeHits(triangles: readonly Triangle[], axis: 0 | 2, positionMm: number): Point3[] {
  const hits: Point3[] = [];
  for (const face of triangles) {
    for (const [a, b] of [[face[0], face[1]], [face[1], face[2]], [face[2], face[0]]] as const) {
      const aSide = a[axis] - positionMm, bSide = b[axis] - positionMm;
      // Both selected planes are strictly between fixture endpoints, avoiding coplanar edge ambiguity.
      if (aSide * bSide < 0) {
        const t = -aSide / (b[axis] - a[axis]);
        hits.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]);
      }
    }
  }
  if (hits.length < 4) {
    const coordinates = triangles.flat().map((p) => p[axis]);
    throw new Error(`No box cut at axis ${axis} = ${positionMm} mm. Mesh spans ${Math.min(...coordinates)} to ${Math.max(...coordinates)} mm.`);
  }
  return hits;
}

type Box = readonly [number, number, number, number];
function bounds(points: readonly Vec2[]): Box {
  expect(points.length).toBeGreaterThanOrEqual(4);
  return [Math.min(...points.map(({ x }) => x)), Math.min(...points.map(({ y }) => y)),
    Math.max(...points.map(({ x }) => x)), Math.max(...points.map(({ y }) => y))];
}
function sameBounds(actual: Box, expected: Box) {
  actual.forEach((value, i) => expect(Math.abs(value - expected[i]!)).toBeLessThanOrEqual(TOLERANCE_MM));
}

function sectionBounds(base: ReturnType<typeof specimen>, cropTopMm: number) {
  const m = new Log(base);
  const crop = { min: { x: 0, y: cropTopMm - 4000 }, max: { x: 1800, y: cropTopMm } };
  m.ok({ type: "create_view", viewId: "section", name: "Transverse section", viewType: "section", crop,
    props: { scale: SCALE, cropView: true, section: { start: { x: 3500, y: 100 }, end: { x: 3500, y: 1800 }, direction: 1, depthMm: 800 } } });
  const section = buildViewScene(m.head, "section").scene;
  expect(section.paper).toEqual({ x: 56, y: 100 });
  const shadedCut = section.primitives.flatMap((p) => p.kind === "fill" && p.grey > 0 && p.grey < 1 ? p.points : []);
  return bounds(shadedCut.map(({ x, y }) => ({ x: (x - 10) * SCALE, y: cropTopMm - (y - 10) * SCALE })));
}

const objTriangles = (model: ReturnType<typeof specimen>) =>
  readObjTriangles(exportObj(model, { kind: "model" }, { unit: "mm", upAxis: "z", centerAtOrigin: false }).bytes);

test("plan, transverse section and OBJ agree on ground-level wall coordinates, including a turned crop", () => {
  const base = specimen(0);
  const triangles = objTriangles(base);
  const planHits = planeHits(triangles, 2, 1200).map(([x, y]) => ({ x, y }));
  const sectionHits = planeHits(triangles, 0, 3500).map(([, y, z]) => ({ x: y - 100, y: z }));
  sameBounds(bounds(planHits), [1200, 700, 6000, 900]);
  sameBounds(bounds(sectionHits), [600, 0, 800, 2700]);

  const m = new Log(base);
  m.ok({ type: "create_view", viewId: "full", name: "Full plan", viewType: "floor_plan", crop: FULL_PLAN,
    props: { level: "Test level", scale: SCALE, cropView: true } });
  m.ok({ type: "create_view", viewId: "turned", name: "Rotated crop", viewType: "floor_plan", crop: CROPPED_PLAN,
    props: { level: "Test level", scale: SCALE, cropView: true, orientation: "true_north" } });
  const modelWithPlans = m.head;
  const full = buildViewScene(modelWithPlans, "full").scene;
  const turned = buildViewScene(modelWithPlans, "turned").scene;
  // The wall is the only drafted geometry on these two plans (no annotations or section marks).
  const wallLines = (scene: typeof full) => scene.primitives.flatMap((p) => p.kind === "line" ? [p.a, p.b] : []);
  // Calculate paper frame and inverse mapping from authored crop and scale,
  // not from the production projection/frame under test.
  expect(full.paper).toEqual({ x: 164, y: 60 });
  sameBounds(bounds(wallLines(full).map(({ x, y }) => ({ x: (x - 10) * SCALE, y: 2000 - (y - 10) * SCALE }))), bounds(planHits));
  expect(turned.paper.x).toBeCloseTo(36, 9);
  expect(turned.paper.y).toBeCloseTo(90, 9);
  const [minX, minY, maxX, maxY] = bounds(planHits);
  sameBounds(bounds(wallLines(turned).map(({ x, y }) => ({ x: 5500 - (y - 10) * SCALE, y: 1300 - (x - 10) * SCALE }))),
    [Math.max(2000, minX), minY, Math.min(5500, maxX), maxY]);

  sameBounds(sectionBounds(base, 3200), bounds(sectionHits));
});

test("the native section honors an authored wall's nonzero placement level", () => {
  sameBounds(sectionBounds(specimen(2400), 5600), [600, 2400, 800, 5100]);
});

test("OBJ and GLB preserve the native section's nonzero wall placement level", () => {
  const base = specimen(2400);
  const m = new Log(base);
  m.ok({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 20000, northSouth: -25000, elevation: 7000 } });
  const obj = (model: typeof base) => exportObj(model, { kind: "model" }, { unit: "mm", upAxis: "z", centerAtOrigin: false }).bytes;
  const bytes = obj(base);
  // Exports are in the model frame, not translated into shared site space.
  expect(new TextDecoder().decode(obj(m.head))).toBe(new TextDecoder().decode(bytes));
  const hits = planeHits(readObjTriangles(bytes), 0, 3500).map(([, y, z]) => ({ x: y - 100, y: z }));
  sameBounds(bounds(hits), sectionBounds(base, 5600));
  const scope = { kind: "level", levelId: asElementId("test-level") } as const;
  const glb = readGltf(exportGlb(base, scope, { centerAtOrigin: false }).bytes, { mmPerUnit: 1000, upAxis: "y" });
  sameBounds([glb.bounds.min[1], glb.bounds.min[2], glb.bounds.max[1], glb.bounds.max[2]], [700, 2400, 900, 5100]);
  expect(Math.abs(glb.bounds.min[0] - 1200)).toBeLessThanOrEqual(TOLERANCE_MM);
  expect(Math.abs(glb.bounds.max[0] - 6000)).toBeLessThanOrEqual(TOLERANCE_MM);
});

test("a run with its own level stays at level plus its authored offset exactly once", () => {
  const m = new Log(specimen(2400));
  m.ok({ type: "route_run", idPrefix: "duct", levelId: "test-level", domain: "duct", elevationMm: 600,
    system: { id: "supply", kind: "supply_air", name: "Supply" }, size: { shape: "round", diameter: 300 },
    points: [{ x: 1200, y: 2000 }, { x: 6000, y: 2000 }] });
  const run = Object.values(m.head.elements).find((element) => element.kind === "run_segment");
  if (!run) throw new Error("fixture route did not save its run segment");
  const mesh = exportObj(m.head, { kind: "elements", ids: [run.id] }, { unit: "mm", upAxis: "z", centerAtOrigin: false });
  const hits = planeHits(readObjTriangles(mesh.bytes), 0, 3500).map(([, y, z]) => ({ x: y, y: z }));
  sameBounds(bounds(hits), [1850, 2850, 2150, 3150]);
});
