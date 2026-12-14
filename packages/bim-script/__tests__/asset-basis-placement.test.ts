/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { MeshCache } from "@permitzip/bim-geometry";
import {
  DEFAULT_SETTINGS, ELEMENTS_CREATE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, asElementId, asRevision, executeCommand, generateAssetBasis, partMesh, partToWorld, setPartMeshProvider, withUpgradePolicy,
  type AssetDesignBasis, type Command, type GeneratedAssetBasis, type ModelState,
} from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { building, defineScript, parts, runScript, sliceModel, units } from "../src";
import { placeAssetMembers } from "../src/asset-basis-placement";

const LEVEL = "candidate-level";
const LEVEL_Z = 913.112;
const FEATURES = [GEOMETRY_SOLID_PROGRAM_2_FEATURE];
const PIN = `sha256:${"a".repeat(64)}`;
const specified = { state: "specified" as const, basis: PIN };
const provisional = { state: "provisional" as const, why: "Synthetic section not confirmed" };

function basis(): AssetDesignBasis {
  const x = [{ id: "x1", label: "X1", at: -1174.123456 }, { id: "x2", label: "X2", at: 1250.431642 },
    { id: "x3", label: "X3", at: 5800.777219 }];
  const y = [{ id: "y1", label: "Y1", at: -2110.1327 }, { id: "y2", label: "Y2", at: 2789.004933 }];
  const n = (xx: string, yy: string, height: number) => ({ x: xx, y: yy, height });
  return { assetId: "mesh-case", revision: "r1", name: "Synthetic asset", unit: "mm", grid: { x, y },
    datum: { mode: "registered", originMm: { x: 30000, y: 12000, z: 1800 }, rotationDeg: 90, toleranceMm: 0.1, sourceDigest: PIN,
      controls: [
        { id: "o", local: { x: 0, y: 0, z: 0 }, sharedMm: { x: 30000, y: 12000, z: 1800 } },
        { id: "x", local: { x: 100, y: 0, z: 0 }, sharedMm: { x: 30000, y: 12100, z: 1800 } },
        { id: "y", local: { x: 0, y: 100, z: 20 }, sharedMm: { x: 29900, y: 12000, z: 1820 } },
      ],
    },
    zones: [{ id: "box", label: "Synthetic space", x0: "x1", x1: "x3", y0: "y1", y1: "y2", floor: -1200, top: 4100, reference: specified }],
    members: [
      { id: "slope", label: "Oblique sloped candidate", a: n("x1", "y1", -87.33458), b: n("x3", "y2", 2595.76665),
        section: { width: 170.12558, depth: 460.44155 }, reference: specified },
      { id: "reverse-level", label: "Reverse flat candidate", a: n("x3", "y1", 3928.7), b: n("x2", "y1", 3928.7),
        section: { width: 177, depth: 302 }, reference: specified },
      { id: "plumb-down", label: "Downward plumb candidate", a: n("x2", "y2", 3000.33333), b: n("x2", "y2", -2000.72111),
        section: { width: 50, depth: 230 }, reference: specified },
      { id: "unplaced", label: "Reference only", a: n("x2", "y1", 200), b: n("x2", "y2", 200), reference: specified },
      { id: "provisional", label: "Keep provisional outside solids", a: n("x1", "y1", 400), b: n("x1", "y2", 400),
        section: { width: 90, depth: 300 }, reference: provisional },
    ],
    sections: [],
  };
}

function apply(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function base(): ModelState {
  return apply({ modelId: "asset-mesh-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: LEVEL, name: "Nonzero authored level", elevationMm: LEVEL_Z });
}

function run(model: ModelState, proof: GeneratedAssetBasis) {
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: ["part_type", "part"] }, parameters: {},
    run(ctx) { ctx.report("placement", placeAssetMembers(ctx, proof, LEVEL)); },
  });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: PIN });
}

type P3 = { x: number; y: number; z: number };
const distance = (a: P3, b: P3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const xyz = (points: ArrayLike<number>): P3[] => {
  const values: P3[] = [];
  for (let i = 0; i < points.length; i += 3) values.push({ x: points[i]!, y: points[i + 1]!, z: points[i + 2]! });
  return values;
};
const cross = (a: P3, b: P3): P3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const sub = (a: P3, b: P3): P3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: P3, b: P3): number => a.x * b.x + a.y * b.y + a.z * b.z;

describe("native asset candidate placement", () => {
  afterEach(() => setPartMeshProvider(null));

  it("builds the verified closed 3D corners for sloped, reverse and plumb members without a second datum transform", async () => {
    const initial = base(), saved = JSON.stringify(initial), proof = generateAssetBasis(basis()), pinned = JSON.stringify(proof);
    const out = await run(initial, proof);
    if (out.kind !== "edits") throw new Error("expected edit preview");
    expect(out.report?.[0]?.value).toEqual({ placed: [
      "asset-candidate:mesh-case-member-slope", "asset-candidate:mesh-case-member-reverse-level", "asset-candidate:mesh-case-member-plumb-down",
    ], referenceOnly: ["mesh-case-member-unplaced", "mesh-case-member-provisional"] });
    const final = out.batches.reduce((model, cmd) => apply(model, cmd), initial);
    expect(JSON.stringify(initial)).toBe(saved);
    expect(JSON.stringify(proof)).toBe(pinned);
    setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
    for (const member of proof.members.filter((candidate) => candidate.geometry !== null)) {
      const expected = member.geometry!.verticesMm;
      const id = asElementId(`asset-candidate:${member.id}`);
      const part = final.elements[id];
      if (part?.kind !== "part") throw new Error("expected native part");
      expect(part.levelId).toBe(LEVEL);
      const type = final.elements[part.typeId];
      if (type?.kind !== "part_type") throw new Error("expected native part type");
      expect(type.definition.category).toBe("generic");
      expect(type.definition.model).toBeDefined();
      const mesh = xyz(partMesh(type.definition, part.values, "fine").positions).map((p) => ({
        ...partToWorld(part, p), z: LEVEL_Z + part.offsetMm + p.z,
      }));
      // The near cap independently proves the exact A datum survived the native
      // stored 0.001 mm sketch/translation precision, before exporter float32.
      for (const vertex of expected.slice(0, 4)) expect(Math.min(...mesh.map((p) => distance(p, vertex)))).toBeLessThan(0.001);
      const exported = extractExportScene(final, { kind: "elements", ids: [id] }, { centerAtOrigin: false });
      expect(exported.nodes).toHaveLength(1);
      expect(exported.triangleCount).toBe(12);
      const node = exported.nodes[0]!;
      const visible = xyz(node.positions);
      for (const corner of expected) expect(Math.min(...visible.map((p) => distance(p, corner)))).toBeLessThan(0.0015);
      for (const actual of visible) expect(Math.min(...expected.map((p) => distance(p, actual)))).toBeLessThan(0.0015);

      const center = { x: (member.a.x + member.b.x) / 2, y: (member.a.y + member.b.y) / 2, z: (member.a.z + member.b.z) / 2 };
      const edges = new Map<string, number>();
      let signedVolume = 0;
      for (let i = 0; i < node.indices.length; i += 3) {
        const tri = [node.indices[i]!, node.indices[i + 1]!, node.indices[i + 2]!].map((j) => sub(visible[j]!, center));
        const [p, q, r] = tri as [P3, P3, P3];
        expect(dot(cross(sub(q, p), sub(r, p)), p)).toBeGreaterThan(0);
        signedVolume += dot(p, cross(q, r)) / 6;
        for (let j = 0; j < 3; j++) {
          const key = [JSON.stringify(tri[j]), JSON.stringify(tri[(j + 1) % 3])].sort().join(";");
          edges.set(key, (edges.get(key) ?? 0) + 1);
        }
      }
      expect([...edges.values()].every((count) => count === 2)).toBe(true);
      const section = member.section!;
      expect(signedVolume / (member.geometry!.lengthMm * section.widthMm * section.depthMm)).toBeCloseTo(1, 5);
    }
  });

  it("refuses an occupied candidate type and leaves the existing model untouched", async () => {
    const proof = generateAssetBasis(basis());
    const existing = parts.part("Synthetic existing type", { category: "generic", type: "Existing" })
      .extrude(parts.rect(units.mm(300), units.mm(350)), { to: units.mm(200) }).build();
    const model = apply(base(), { type: "place_part", partId: "unrelated", typeId: "asset-candidate-type:mesh-case-member-slope",
      partType: existing, levelId: LEVEL, position: { x: 0, y: 0 } });
    const snapshot = JSON.stringify(model);
    await expect(run(model, proof)).rejects.toThrow(/already has a placement or part type/);
    expect(JSON.stringify(model)).toBe(snapshot);
  });
});

it("retains a registered library grid and member IDs across a reading-room ceiling change", async () => {
  // Synthetic split-level library, authored in inches. A quarter turn clockwise maps
  // local +X to shared -Y. The imported survey is already expressed in millimetres.
  const library: AssetDesignBasis = {
    assetId: "library", revision: "a", name: "Library", unit: "in",
    datum: { mode: "registered", sourceDigest: PIN, originMm: { x: 70000, y: 92000, z: 4500 },
      rotationDeg: -90, toleranceMm: 0.1, controls: [
        { id: "origin", local: { x: 0, y: 0, z: 0 }, sharedMm: { x: 70000, y: 92000, z: 4500 } },
        { id: "east", local: { x: 400, y: 0, z: 0 }, sharedMm: { x: 70000, y: 81840, z: 4500 } },
        { id: "upper", local: { x: 0, y: 300, z: 120 }, sharedMm: { x: 77620, y: 92000, z: 7548 } },
      ] },
    grid: {
      x: [{ id: "west", label: "A", at: -100 }, { id: "core", label: "B", at: 0 }, { id: "east", label: "C", at: 400 }],
      y: [{ id: "front", label: "1", at: 0 }, { id: "rear", label: "2", at: 300 }],
    },
    zones: [
      { id: "stacks", label: "Stacks", x0: "west", x1: "east", y0: "front", y1: "rear", floor: -10, top: 120, reference: specified },
      { id: "reading", label: "Reading room", x0: "core", x1: "east", y0: "front", y1: "rear", floor: 120, top: 240, reference: specified },
    ],
    members: [{ id: "gallery", label: "Gallery edge", a: { x: "core", y: "rear", height: 118 },
      b: { x: "east", y: "rear", height: 118 }, section: { width: 4, depth: 4 }, reference: specified }],
    sections: [{ id: "through", axis: "x", station: "core" }],
  };
  const raised = { ...library, revision: "b", zones: library.zones.map(z => z.id === "reading" ? { ...z, top: 250 } : z) };
  const initial = base();
  async function place(input: AssetDesignBasis, reviewedSha256: string, features = [...FEATURES, ELEMENTS_CREATE_FEATURE]) {
    const script = defineScript({
      kind: "layout", reads: { levels: true, kinds: ["grid", "part_type", "part"] }, parameters: {},
      run(ctx) { building.placeAssetBasis(ctx, input, { level: LEVEL, reviewedSha256 }); },
    });
    const out = await runScript(script, { slice: sliceModel(initial, script.manifest.reads, [], features), values: {}, scriptHash: PIN });
    if (out.kind !== "edits") throw new Error("Missing library preview");
    return out.batches.reduce((model, cmd) => apply(model, cmd), initial);
  }
  const first = building.previewAssetBasis(library), second = building.previewAssetBasis(raised);
  expect(first.frame.controls.map(c => c.residualMm)).toEqual([0, 0, 0]);
  expect(first.planBounds.max).toEqual({ x: 10160, y: 7620, z: 0 });
  // The gallery is centred on the rear grid, so its body projects another two inches.
  expect(first.bounds).toEqual({ min: { x: -2540, y: 0, z: -254 }, max: { x: 10160, y: 7670.8, z: 6096 } });
  expect(second.bounds.max.z).toBe(6350);
  expect(building.compareAssetBases(library, raised)).toMatchObject({
    added: [], removed: [], frameChanged: false, changed: ["library-section-through", "library-zone-reading"],
  });
  await expect(place(library, first.sha256, FEATURES)).rejects.toThrow(/drawn elements/);
  const a = await place(library, first.sha256), b = await place(raised, second.sha256);
  expect(a.elements["library-axis-x-west"]).toMatchObject({
    kind: "grid", label: "A", start: { x: -2540, y: 0 }, end: { x: -2540, y: 7620 },
  });
  expect(a.elements["asset-candidate:library-member-gallery"]).toMatchObject({ kind: "part", levelId: LEVEL });
  expect(Object.values(a.elements).filter(e => e.kind === "grid")).toHaveLength(5);
  expect(b.elements).toEqual(a.elements);
  await expect(place(raised, first.sha256)).rejects.toThrow(/changed since review/);
  expect(Object.keys(initial.elements)).toEqual([LEVEL]);
});
