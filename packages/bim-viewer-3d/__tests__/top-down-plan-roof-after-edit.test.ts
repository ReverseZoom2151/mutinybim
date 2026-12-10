/**
 * @jest-environment node
 *
 * Reported by Mike (Dec 2026): the Top-down plan draws the roof over
 * everything after any edit. The Top-down plan cuts the whole model just above
 * the lowest floor, so the roof is cut away and the floor below shows. Every
 * edit redraws the model, and the redraw raised the cut above everything drawn
 * (the roof included), so the roof came back and covered the plan.
 *
 * Fails on main: after moving one ground-floor wall the cut sits above the roof.
 */
import * as THREE from "three";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { MM } from "../src/coords";
import { DEFAULT_ELEVATIONS, modelSolids } from "../src/native-geometry";
import { solidsTopMm } from "../src/live-view";
import { ModelViewer3D } from "../src/viewer";

installFirstPartyAddOns();

const FT = 304.8;

/** A two-storey house: walls and a slab on each floor, a flat roof on the Roof level. */
function house(): Log {
  const m = new Log({ modelId: "house", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
  m.ok({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 10 * FT });
  m.ok({ type: "create_level", levelId: "RF", name: "Roof", elevationMm: 20 * FT });
  const outline = [
    { x: 0, y: 0 },
    { x: 9000, y: 0 },
    { x: 9000, y: 6000 },
    { x: 0, y: 6000 },
  ];
  for (const [prefix, levelId] of [["w1", "L1"], ["w2", "L2"]] as const) {
    m.ok({ type: "create_elements", idPrefix: prefix, levelId, kind: "wall", points: [...outline, outline[0]!], size: { thicknessMm: 152, heightMm: 9 * FT } });
    m.ok({ type: "create_element", elementId: `slab-${levelId}`, levelId, kind: "slab", placement: { kind: "area", outline }, size: { thicknessMm: 152 } });
  }
  m.ok({ type: "create_element", elementId: "roof", levelId: "RF", kind: "architecture.roof", placement: { kind: "area", outline }, size: { thicknessMm: 254 }, values: { "architecture.roof_form": "flat" } });
  return m;
}

/** The viewer's drawing state, without a WebGL canvas: the real setAuthored, plan cut and native drawing. */
function viewer(): ModelViewer3D {
  const v = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  const line = new THREE.LineBasicMaterial();
  const noop = () => undefined;
  Object.assign(v, {
    mode: "3d",
    cutPlane: null,
    elevations: DEFAULT_ELEVATIONS,
    authoredLevels: null,
    lastAuthored: null,
    nativeRoot: new THREE.Group(),
    travelGhostRoot: new THREE.Group(),
    travelGhostSelection: null,
    positionPreview: null,
    nativeEntries: [],
    nativeEntriesByElement: new Map(),
    instanceSlotsByElement: new Map(),
    lastSolids: [],
    selectedRoot: new THREE.Group(),
    instanceLookup: new Map(),
    batchedIds: new Set(),
    solidsById: new Map(),
    hiddenGroups: new Set(),
    hiddenElements: new Set(),
    selected: null,
    selectedOverlayShown: false,
    groupIds: new Set(),
    groupRoot: new THREE.Group(),
    displayContext: null,
    categoryView: null,
    groundShadowPlane: null,
    markers: new Map(),
    isolatedLevel: null,
    palette: { edge: line, selectedEdge: line, selected: new THREE.MeshBasicMaterial(), provisional: new THREE.MeshBasicMaterial(), groupSelected: new THREE.MeshBasicMaterial() },
    material: () => new THREE.MeshStandardMaterial(),
    markPlanFootprintsStale: noop,
    drawHighlight: noop,
    drawOverlay: noop,
    drawPlanSymbols: noop,
    drawCadUnderlays: noop,
    invalidateShadows: noop,
    applyClipping: noop,
    refreshOrbitFallback: async () => undefined,
  });
  return v;
}

/** Open the Top-down plan as the editor does: plan mode, cut just above the lowest floor (resetPlanCut). */
function openTopDownPlan(v: ModelViewer3D) {
  Object.assign(v, { mode: "plan", cutPlane: new THREE.Plane(new THREE.Vector3(0, -1, 0), 0) });
  v.resetPlanCut();
}

const cutMm = (v: ModelViewer3D) => (v as unknown as { cutPlane: THREE.Plane }).cutPlane.constant / MM;

describe("the Top-down plan keeps its cut after an edit", () => {
  it("moving a ground-floor wall leaves the roof cut away", () => {
    const m = house();
    const v = viewer();
    v.setAuthored(m.head);
    openTopDownPlan(v);
    const roofBottomMm = 20 * FT - 254;
    const opened = cutMm(v);
    // Before any edit the cut sits low, so the roof is cut away.
    expect(opened).toBeLessThan(roofBottomMm);

    m.ok({ type: "move_elements", ids: ["w1-1"], delta: { x: 0, y: -300 } });
    v.setAuthored(m.head);
    // The moved wall shows (the cut never hides work that just changed) and the roof stays cut away.
    const wallTopMm = solidsTopMm(modelSolids(m.head).filter((s) => s.elementId === "w1-1"))!;
    expect(cutMm(v)).toBeGreaterThan(wallTopMm);
    expect(cutMm(v)).toBeLessThan(roofBottomMm);
  });

  it("a redraw with nothing changed (a selection, a display switch) keeps the cut where it was", () => {
    const m = house();
    const v = viewer();
    v.setAuthored(m.head);
    openTopDownPlan(v);
    const opened = cutMm(v);
    v.setAuthored(m.head);
    expect(cutMm(v)).toBe(opened);
  });

  it("work just drawn above the cut still raises it", () => {
    const m = house();
    const v = viewer();
    v.setAuthored(m.head);
    openTopDownPlan(v);
    m.ok({ type: "create_elements", idPrefix: "high", levelId: "L2", kind: "wall", points: [{ x: 1000, y: 1000 }, { x: 3000, y: 1000 }], size: { thicknessMm: 152, heightMm: 9 * FT } });
    v.setAuthored(m.head);
    const top = solidsTopMm(modelSolids(m.head).filter((s) => s.elementId === "high-1"))!;
    expect(cutMm(v)).toBeGreaterThan(top);
  });
});
