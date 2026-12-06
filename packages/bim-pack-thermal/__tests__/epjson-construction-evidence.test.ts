// SPDX-License-Identifier: Apache-2.0

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  applyChangeset, asElementId, asRevision, canonicalJson, commandSchema, DEFAULT_SETTINGS, planCommit, withUpgradePolicy,
  type Changeset, type MaterialLayerSet, type ModelState,
} from "@permitzip/bim-kernel";
import { compileModelToEpJson, THERMAL_EPJSON_EXPORT_TARGET, validateEpJsonDocument } from "../src";

beforeAll(installFirstPartyAddOns);

const hostId = "shared-wall";
const layerSetId = "synthetic-partition";
const layerSet: MaterialLayerSet = {
  id: layerSetId,
  layers: [
    { materialId: "architecture.gypsum_partition", thicknessMm: 20 },
    { materialId: "architecture.cmu_concrete", thicknessMm: 180 },
  ],
};

function savedPair() {
  const initial: ModelState = {
    modelId: "thermal-construction-source-test", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS,
  };
  const log: Changeset[] = [];
  let head = initial;
  function save(raw: unknown) {
    const command = commandSchema.parse(raw);
    const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
      idempotencyKey: `construction-test-${log.length + 1}`, baseRevision: head.revision,
      actor: { id: "human:reviewer", name: "Reviewer", kind: "human" }, command,
    }, () => "2026-12-01T10:00:00Z", log));
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    head = result.model;
    log.push(result.changeset);
  }
  function reopen() {
    const saved = log.reduce((snapshot, row) => applyChangeset(snapshot, row), initial);
    expect(canonicalJson(saved)).toBe(canonicalJson(head));
    return saved;
  }
  save({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  save({
    type: "create_element", elementId: hostId, kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 },
    placement: { kind: "line", start: { x: 4000, y: 0 }, end: { x: 4000, y: 3000 } },
  });
  save({
    type: "create_hosted", elementId: "fixture-door", kind: "opening", openingType: "door", hostId, s: 1500, side: 1,
    size: { widthMm: 1000, heightMm: 2000 }, values: { "architecture.thermal_transmittance": 2.2 },
  });
  save({
    type: "create_space",
    spaces: [[0, 4000, "west"], [4000, 8000, "east"]].map(([x0, x1, key], i) => ({
      spaceId: `${key}-zone`, number: `0${i + 1}`, name: `${key} zone`, levelId: "L1", ceilingHeightMm: 3000,
      outline: [{ x: x0, y: 0 }, { x: x1, y: 0 }, { x: x1, y: 3000 }, { x: x0, y: 3000 }],
    })),
  });
  const unassigned = reopen();
  save({ type: "set_element_values", elementIds: [hostId], values: { "material.layer_set": layerSetId } });
  const declared = reopen();
  save({ type: "set_element_values", elementIds: [hostId], values: { "thermal.r_value": 1.75 } });
  return { unassigned, declared, withR: reopen() };
}

type Compiled = ReturnType<typeof compileModelToEpJson>;
type EpVertices = readonly { vertex_x_coordinate: number; vertex_y_coordinate: number; vertex_z_coordinate: number }[];
type EpSurface = {
  zone_name: string; construction_name: string; outside_boundary_condition: string; outside_boundary_condition_object: string;
  vertices: EpVertices;
};

function pair(compiled: Compiled) {
  return [...compiled.surfaceConstructionEvidence.values()].filter((row) => row.sourceElementId === hostId);
}

function surfaceRows(compiled: Compiled) {
  const doc = JSON.parse(compiled.jsonText);
  return [doc as Record<string, unknown>, doc["BuildingSurface:Detailed"] as Record<string, EpSurface>] as const;
}

/** Independent area and winding in the y/z plane of this fixture's x=4 m wall. */
function signedArea(vertices: EpVertices): number {
  return vertices.reduce((sum, point, i) => {
    const next = vertices[(i + 1) % vertices.length]!;
    expect(point.vertex_x_coordinate).toBe(4);
    return sum + point.vertex_y_coordinate * next.vertex_z_coordinate - next.vertex_y_coordinate * point.vertex_z_coordinate;
  }, 0) / 2;
}

it("binds both emitted interzone faces to actual used layers or actual fallback without changing their physical export", () => {
  const { unassigned, declared, withR } = savedPair();
  const layerOptions = { materialLayerSets: new Map([[layerSetId, layerSet]]) };
  const a = compileModelToEpJson(unassigned);
  const b = compileModelToEpJson(declared);
  const c = compileModelToEpJson(declared, layerOptions);
  const d = compileModelToEpJson(withR);
  expect(b.jsonText).toBe(a.jsonText); // A model declaration alone cannot change what the compiler knew.
  expect(b.digest).toBe(a.digest);
  expect(pair(a)).toHaveLength(2);
  expect(pair(a).every((face) => face.source === "category-default" && face.layerSet === undefined)).toBe(true);
  expect(pair(b).every((face) => face.source === "category-default" && face.layerSet?.status === "catalogue-not-supplied")).toBe(true);
  expect(pair(c).every((face) => face.source === "layer-set" && face.layerSet?.status === "used")).toBe(true);
  expect(pair(d).every((face) => face.source === "surface-r" && face.layerSet?.status === "catalogue-not-supplied")).toBe(true);
  const empty = compileModelToEpJson(declared, { materialLayerSets: new Map() });
  const noUsableLayer = compileModelToEpJson(declared, { materialLayerSets: new Map([[layerSetId, { ...layerSet, layers: [] }]]) });
  expect(pair(empty).every((face) => face.layerSet?.status === "not-in-catalogue")).toBe(true);
  expect(pair(noUsableLayer).every((face) => face.layerSet?.status === "no-usable-layers")).toBe(true);
  expect(empty.jsonText).toBe(b.jsonText);
  // Preserve the existing empty-assembly minimum resistance rather than relabelling it as the category default.
  expect(pair(noUsableLayer).every((face) => face.source === "assembly-resistance" && face.constructionName === "Const_NoMass_R0_05")).toBe(true);

  const actual = [
    [b, "Const_InteriorWall_Default", ["Mat_InteriorWall_Default"]],
    [c, "Const_LayerSet_synthetic-partition", ["architecture.gypsum_partition_t20", "architecture.cmu_concrete_t180"]],
    [d, "Const_NoMass_R1_75", ["Mat_NoMass_R1_75"]],
  ] as const;
  for (const [run, constructionName, layerNames] of actual) {
    const [doc, rows] = surfaceRows(run);
    expect(validateEpJsonDocument(doc)).toMatchObject({ ok: true, errors: [] });
    expect(pair(run)).toHaveLength(2);
    const [f, g] = pair(run);
    if (!f || !g) throw new Error("Missing the emitted paired faces");
    const surface = rows[f.epSurfaceName]!;
    const partner = rows[g.epSurfaceName]!;
    for (const [self, other] of [[f, g], [g, f]] as const) {
      const row = rows[self.epSurfaceName]!;
      expect(self.constructionName).toBe(constructionName);
      expect(row).toMatchObject({ construction_name: constructionName, outside_boundary_condition: "Surface",
        outside_boundary_condition_object: other.epSurfaceName });
      const west = run.spaceToZoneName.get(asElementId("west-zone"));
      expect(signedArea(row.vertices)).toBe(row.zone_name === west ? 9 : -9);
    }
    expect(surface.outside_boundary_condition_object).toBe(g.epSurfaceName);
    expect(partner.outside_boundary_condition_object).toBe(f.epSurfaceName);
    expect((doc.Construction as Record<string, Record<string, string>>)[constructionName]).toEqual(
      Object.fromEntries(layerNames.map((name, i) => [i === 0 ? "outside_layer" : `layer_${i + 1}`, name])),
    );
    const fen = doc["FenestrationSurface:Detailed"] as Record<string, Record<string, string | number>>;
    const openings = Object.entries(fen).filter(([, opening]) => [f.epSurfaceName, g.epSurfaceName].includes(String(opening.building_surface_name)));
    expect(openings).toHaveLength(2);
    for (const [name, opening] of openings) {
      const pin = fen[String(opening.outside_boundary_condition_object)];
      expect(pin?.outside_boundary_condition_object).toBe(name);
      expect(pin?.building_surface_name).not.toBe(opening.building_surface_name);
      // The unrounded fixture is a 1 m by 2 m rectangle on the 9 m² face.
      expect(Math.abs((Number(opening.vertex_1_y_coordinate) - Number(opening.vertex_3_y_coordinate))
        * (Number(opening.vertex_1_z_coordinate) - Number(opening.vertex_3_z_coordinate)))).toBe(2);
    }
  }
  const doc = (run: Compiled) => JSON.parse(run.jsonText);
  expect(doc(b)["Material:NoMass"].Mat_InteriorWall_Default.thermal_resistance).toBe(0.45);
  expect(doc(c).Material["architecture.gypsum_partition_t20"]).toMatchObject({ thickness: 0.02, conductivity: 0.16 });
  expect(doc(c).Material["architecture.cmu_concrete_t180"]).toMatchObject({ thickness: 0.18, conductivity: 0.85 });
  expect(doc(d)["Material:NoMass"].Mat_NoMass_R1_75.thermal_resistance).toBe(1.75);

  const exportResult = THERMAL_EPJSON_EXPORT_TARGET.write({
    model: declared, scope: { kind: "model" }, project: { id: "synthetic", name: "Synthetic partition" },
    timeStamp: "2026-12-01T10:00:00Z",
  });
  expect(new TextDecoder().decode(exportResult.bytes)).toBe(b.jsonText);
  const warning = exportResult.warnings.find((note) => /no catalogue was supplied/.test(note));
  expect(warning).toMatch(/2 surface\(s\).*synthetic-partition/);
  for (const face of pair(b)) expect(warning).toContain(`${face.epSurfaceName} → ${face.constructionName}`);
  const defaultWarning = b.warnings.find((note) => /used a built-in category construction/.test(note));
  expect(defaultWarning).toMatch(/12 surface\(s\)/);
  expect(defaultWarning?.split("Examples: ")[1]?.split(", ")).toHaveLength(5);
  expect(c.warnings.some((note) => /no catalogue was supplied|synthetic-partition/.test(note))).toBe(false);
  expect(d.warnings.find((note) => /no catalogue was supplied/.test(note))).toContain("Const_NoMass_R1_75");
});
