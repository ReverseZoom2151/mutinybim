import { angleBetween, dist3, fittingBody, linksOf, portInfo, sameSize, straightPiece, type BimElement, type ModelState, type RunSize } from "@permitzip/bim-kernel";
import type { StepEntity, StepGraph, StepValue } from "./step";

export const IFC4_SCHEMA = "IFC4" as const;

export class Ifc4ProfileRefusal extends Error {
  constructor(reason: string) {
    super(`IFC4 export stopped: ${reason} No IFC4 file was written. Use IFC4X3_ADD2 for a full model.`);
    this.name = "Ifc4ProfileRefusal";
  }
}

const reject = (reason: string): never => { throw new Ifc4ProfileRefusal(reason); };

// The bounded product graph supported by this target. Counts are the entity
// slots, including inherited attributes, as checked on the IFC4 target schema.
// Unknown entities are refused even if the 4.3 writer could serialize them.
const IFC4_ARITY: Readonly<Record<string, number>> = {
  IFCARBITRARYCLOSEDPROFILEDEF: 3, IFCPOLYLINE: 1,
  IFCCABLECARRIERSEGMENT: 9, IFCCABLECARRIERFITTING: 9, IFCCABLESEGMENT: 9, IFCCABLEFITTING: 9,
  IFCAXIS2PLACEMENT2D: 2, IFCAXIS2PLACEMENT3D: 3, IFCBUILDING: 12, IFCBUILDINGSTOREY: 10,
  IFCCARTESIANPOINT: 1, IFCCARTESIANPOINTLIST3D: 1, IFCCIRCLEPROFILEDEF: 4, IFCDIRECTION: 1,
  IFCDISTRIBUTIONPORT: 10, IFCDISTRIBUTIONSYSTEM: 7, IFCDOOR: 13, IFCDUCTFITTING: 9, IFCDUCTSEGMENT: 9, IFCEXTRUDEDAREASOLID: 4,
  IFCGEOGRAPHICELEMENT: 9,
  IFCGEOMETRICREPRESENTATIONCONTEXT: 6, IFCGEOMETRICREPRESENTATIONSUBCONTEXT: 10, IFCGROUP: 5,
  IFCLOCALPLACEMENT: 2, IFCMAPCONVERSION: 8, IFCMATERIAL: 3, IFCOPENINGELEMENT: 9, IFCPIPEFITTING: 9, IFCPIPESEGMENT: 9, IFCPRODUCTDEFINITIONSHAPE: 3,
  IFCPROJECT: 9, IFCPROJECTEDCRS: 7, IFCPROPERTYSET: 5, IFCPROPERTYSINGLEVALUE: 4, IFCRECTANGLEPROFILEDEF: 5,
  IFCRELAGGREGATES: 6, IFCRELASSIGNSTOGROUP: 7, IFCRELASSOCIATESMATERIAL: 6, IFCRELCONNECTSPORTS: 7, IFCRELCONTAINEDINSPATIALSTRUCTURE: 6,
  IFCRELDEFINESBYPROPERTIES: 6, IFCRELDEFINESBYTYPE: 6, IFCRELFILLSELEMENT: 6, IFCRELNESTS: 6, IFCRELVOIDSELEMENT: 6,
  IFCSIUNIT: 4, IFCSHAPEREPRESENTATION: 4, IFCSITE: 14, IFCTRIANGULATEDFACESET: 5, IFCUNITASSIGNMENT: 1,
  IFCWALL: 9, IFCWALLTYPE: 10, IFCWINDOW: 13,
};

// Selected subset of the target enumerations, not the 4.3 writer's enums.
const DOOR_OPERATIONS = new Set(["SINGLE_SWING_LEFT", "SINGLE_SWING_RIGHT", "DOUBLE_DOOR_SINGLE_SWING", "DOUBLE_SWING_LEFT", "DOUBLE_SWING_RIGHT", "DOUBLE_DOOR_DOUBLE_SWING",
  "SLIDING_TO_LEFT", "SLIDING_TO_RIGHT", "DOUBLE_DOOR_SLIDING", "FOLDING_TO_LEFT", "FOLDING_TO_RIGHT", "DOUBLE_DOOR_FOLDING", "REVOLVING", "ROLLINGUP", "SWING_FIXED_LEFT", "SWING_FIXED_RIGHT", "NOTDEFINED"]);
const WINDOW_PARTITIONS = new Set(["SINGLE_PANEL", "DOUBLE_PANEL_VERTICAL", "DOUBLE_PANEL_HORIZONTAL", "TRIPLE_PANEL_VERTICAL", "TRIPLE_PANEL_BOTTOM", "TRIPLE_PANEL_TOP", "TRIPLE_PANEL_LEFT", "TRIPLE_PANEL_RIGHT", "TRIPLE_PANEL_HORIZONTAL", "NOTDEFINED"]);
const DATA_TYPES = new Set(["IFCBOOLEAN", "IFCLABEL", "IFCREAL", "IFCLENGTHMEASURE", "IFCNONNEGATIVELENGTHMEASURE", "IFCPOSITIVELENGTHMEASURE", "IFCRATIOMEASURE"]);
const NON_PRODUCT = new Set(["determination", "organization", "sheet", "view", "viewport", "drawing_item", "view_template"]);
const COMMON_FIELDS = ["architecture.is_external", "mark"];
const OPENING_FIELDS = ["opening.sill_mm"];
interface ServiceProfile {
  readonly domain: "duct" | "pipe" | "profile";
  readonly predefinedType: string;
  readonly profile?: {
    readonly open: boolean;
    readonly segment: string;
    readonly elbow: string;
    readonly family: string;
    readonly portType: string;
  };
}

const SERVICE_TYPES = new Map<string, ServiceProfile>([
  ["supply_air", { domain: "duct", predefinedType: "AIRCONDITIONING" }],
  ["heating_water_supply", { domain: "pipe", predefinedType: "HEATING" }],
  ["chilled_water_supply", { domain: "pipe", predefinedType: "CHILLEDWATER" }],
  ["chilled_water_return", { domain: "pipe", predefinedType: "CHILLEDWATER" }],
  ["electrical.data_tray", { domain: "profile", predefinedType: "DATA", profile: {
    open: true, segment: "IFCCABLECARRIERSEGMENT", elbow: "IFCCABLECARRIERFITTING", family: "profile.data_tray.bend", portType: "CABLECARRIER",
  } }],
  ["electrical.busway_path", { domain: "profile", predefinedType: "ELECTRICAL", profile: {
    open: false, segment: "IFCCABLESEGMENT", elbow: "IFCCABLEFITTING", family: "profile.busway.bend", portType: "CABLE",
  } }],
  ["civil.storm", { domain: "pipe", predefinedType: "STORMWATER" }],
]);
const TERRAIN = "civil.grading_surface";
const isTerrain = (kind: string) => kind === TERRAIN;
const terrainFaceCount = (row: BimElement): number => {
  const faces: unknown = Reflect.get(row, "faces");
  return Array.isArray(faces) ? faces.length : 0;
};
const TERRAIN_TYPE = new Set(["TERRAIN"]);
const BEND_TYPE = new Set(["BEND"]);
const PIPE_TYPES = new Set(["RIGIDSEGMENT", "CULVERT", "NOTDEFINED"]);
const bodyType = new Map([
  ["IFCWALL", "SweptSolid"], ["IFCDOOR", "SweptSolid"], ["IFCWINDOW", "SweptSolid"], ["IFCOPENINGELEMENT", "SweptSolid"],
  ["IFCDUCTSEGMENT", "SweptSolid"], ["IFCPIPESEGMENT", "SweptSolid"],
  ["IFCCABLECARRIERSEGMENT", "SweptSolid"], ["IFCCABLESEGMENT", "SweptSolid"],
  ["IFCCABLECARRIERFITTING", "Tessellation"], ["IFCCABLEFITTING", "Tessellation"],
  ["IFCDUCTFITTING", "Tessellation"], ["IFCPIPEFITTING", "Tessellation"], ["IFCGEOGRAPHICELEMENT", "Tessellation"],
]);
const validSize = (size: RunSize, service: ServiceProfile): boolean => {
  const positive = (v: number) => Number.isFinite(v) && v > 0;
  if (service.profile) {
    if (size.shape !== "rect" || !positive(size.width) || !positive(size.height)) return false;
    const wall = size.openWallMm;
    return service.profile.open ? wall !== undefined && positive(wall) && wall < size.height && 2 * wall < size.width : wall === undefined;
  }
  return service.domain === "duct"
    ? size.shape === "rect" ? positive(size.width) && positive(size.height) : size.shape === "round" && positive(size.diameter)
    : size.shape === "pipe" && positive(size.nominalMm);
};

export function assertIfc4Source(model: ModelState): void {
  if (model.connections.length) reject("The native model carries separate equipment connections not covered by this profile.");
  const rows = Object.values(model.elements);
  const routes = rows.filter((el) => el.kind === "run_segment" || el.kind === "run_fitting");
  const systemsInUse = new Set(routes.map((el) => el.systemId));
  const levels = rows.filter((el) => el.kind === "level");
  const byName = new Map(levels.map((el) => [el.name, el.id]));
  const byId = new Set<string>(levels.map((el) => el.id));
  if (byName.size !== levels.length || levels.some((level) => typeof level.name !== "string" || !level.name.trim() || !Number.isFinite(level.elevationMm))) {
    reject("Storeys must have unique nonempty names and finite elevations.");
  }
  const storey = (name: string | undefined) => name && (byId.has(name) ? name : byName.get(name));
  if (!rows.some((el) => el.kind === "wall" || el.kind === "run_segment" || isTerrain(el.kind))) reject("The bounded profile needs a supported physical element on a named storey.");
  // On profile routes, native centreline endpoints are the bend's work point.
  // The actual cut faces are the port positions the writer exports.
  type CutPose = { position: { x: number; y: number; z: number }; direction: { x: number; y: number; z: number } };
  const poses = new Map<string, ReadonlyMap<string, CutPose>>();
  const atCutFace = (row: typeof routes[number], name: string, nominal: CutPose): CutPose | undefined => {
    if (row.domain !== "profile") return nominal;
    let ports = poses.get(row.id);
    if (!ports) {
      if (row.kind === "run_segment") {
        const trim = straightPiece(model.elements, row);
        const a = portInfo(model.elements, { elementId: row.id, port: "start" });
        const b = portInfo(model.elements, { elementId: row.id, port: "end" });
        ports = new Map([
          ...(a ? [["start", { position: trim.start, direction: a.direction }] as const] : []),
          ...(b ? [["end", { position: trim.end, direction: b.direction }] as const] : []),
        ]);
      } else {
        const body = fittingBody(model.elements, row);
        ports = new Map(Object.entries(body.faces).map(([id, face]) => [id, { position: face.center, direction: face.normal }]));
      }
      poses.set(row.id, ports);
    }
    return ports.get(name);
  };
  for (const el of rows) {
    if (el.kind === "site") {
      if (el.id !== "site" || el.location || el.climate || el.designConditions?.length) reject(`${el.id} has site data beyond the supported local/shared transform.`);
      const crs = el.crs;
      if (crs && (!crs.crsCode?.trim() || crs.linearUnit !== "m" || crs.benchmarks?.length || (crs.gridScaleFactor !== undefined && (!Number.isFinite(crs.gridScaleFactor) || crs.gridScaleFactor <= 0)))) {
        reject(`${el.id} needs a named metre CRS, a positive scale and no survey benchmark records for this IFC4 profile.`);
      }
      continue;
    }
    if (el.kind === "level" || NON_PRODUCT.has(el.kind)) continue;
    if (el.kind === "mep_system") {
      if (!systemsInUse.has(el.id) || SERVICE_TYPES.get(el.systemKind)?.domain !== el.domain
        || el.design || el.fittingDefaults || el.coefficientTable || Object.keys(el.values ?? {}).length) reject(`${el.id} has an unsupported system kind, design settings or no in-scope run members.`);
      continue;
    }
    if (el.kind === "run_segment" || el.kind === "run_fitting") {
      const system = model.elements[el.systemId];
      const service = system?.kind === "mep_system" ? SERVICE_TYPES.get(system.systemKind) : undefined;
      if (system?.kind !== "mep_system" || system.domain !== el.domain || !service || service.domain !== el.domain
        || !byId.has(el.levelId) || storey(el.partition?.level) !== el.levelId || el.insulation) {
        return reject(`${el.id} needs an in-scope service and storey, without insulation.`);
      }
      if (el.kind === "run_segment") {
        if (el.flex || el.branches.length || el.flow !== 0 || !validSize(el.size, service) || Object.keys(el.values ?? {}).length
          || (service.profile && el.start.z !== el.end.z) || !Number.isFinite(dist3(el.start, el.end)) || dist3(el.start, el.end) <= 0) {
          reject(`${el.id} is not a straight solid supported 2-port segment without branches, loads or custom values.`);
        }
      } else if (el.fittingType !== "elbow" || el.host || el.coefficientOverride || el.ports.length !== 2 ||
        (service.profile && (el.family !== service.profile.family || el.ports[0]?.position.z !== el.ports[1]?.position.z)) ||
        new Set(el.ports.map((p) => p.id)).size !== 2 || !el.ports.every((p) => p.link && validSize(p.size, service))) {
        reject(`${el.id} is not a supported two-port elbow joined at both ends.`);
      }
      for (const [port, other] of linksOf(el)) {
        const peer = model.elements[other.elementId];
        const a = portInfo(model.elements, { elementId: el.id, port });
        const b = portInfo(model.elements, other);
        const faceA = a ? atCutFace(el, port, a) : undefined;
        const faceB = b && (peer?.kind === "run_segment" || peer?.kind === "run_fitting") ? atCutFace(peer, other.port, b) : undefined;
        if ((peer?.kind !== "run_segment" && peer?.kind !== "run_fitting") || peer.systemId !== el.systemId || peer.levelId !== el.levelId
          || b?.link?.elementId !== el.id || b.link.port !== port || !a?.size || !b.size || !sameSize(a.size, b.size)
          || !faceA || !faceB || !(dist3(faceA.position, faceB.position) <= 0.01) || !(angleBetween(faceA.direction, faceB.direction) >= 179)) {
          reject(`${el.id}/${port} is not a reciprocal, coincident and opposed same-size joint on this service and storey.`);
        }
      }
      continue;
    }
    if (isTerrain(el.kind)) {
      const levelId: unknown = Reflect.get(el, "levelId");
      if (typeof levelId !== "string" || storey(el.partition?.level) !== levelId || !byId.has(levelId) || Reflect.get(el, "classId") !== TERRAIN || terrainFaceCount(el) === 0) {
        reject(`${el.id} is not a supported native terrain surface on a named storey.`);
      }
      continue;
    }
    if (el.kind !== "wall" && el.kind !== "opening") {
      reject(`${el.id} (${el.kind}) is outside the wall, hosted door and hosted window profile and the supported service and terrain subsets.`);
      continue;
    }
    const kind = el.kind === "wall" ? "wall" : el.openingType;
    if (kind !== "wall" && kind !== "door" && kind !== "window") reject(`${el.id} has opening kind ${kind}, which this profile does not support.`);
    if (el.typeId || (el.classId && el.classId !== `arch.${kind}`)) reject(`${el.id} uses a custom class or named type not supported by this profile.`);
    const levelId = storey(el.partition?.level);
    if (!levelId) reject(`${el.id} does not name an existing storey.`);
    if (el.kind === "wall") {
      const p = el.placement;
      if (el.bodyProfile?.length || (p && (p.kind !== "line" || p.startOffsetMm !== 0 || p.endOffsetMm !== 0 || p.lateral !== "center" || p.vertical !== "bottom"))) {
        reject(`${el.id} is not a straight, constant-height wall based at its storey.`);
      }
      if (p?.kind === "line" && p.levelId !== levelId) reject(`${el.id} names different placement and containment storeys.`);
      if (![el.start.x, el.start.y, el.end.x, el.end.y, el.height, el.thickness].every(Number.isFinite)
        || el.height <= 0 || el.thickness <= 0 || (el.start.x === el.end.x && el.start.y === el.end.y)) reject(`${el.id} has no finite wall body.`);
    } else {
      const host = model.elements[el.hostId];
      if (el.placement || host?.kind !== "wall" || storey(host.partition?.level) !== levelId) reject(`${el.id} needs an ordinary wall host on its own storey.`);
      if (![el.position.x, el.position.y, el.offset, el.width, el.height].every(Number.isFinite) || el.width <= 0 || el.height <= 0) reject(`${el.id} has no finite opening body.`);
    }
    const keys = new Set([...COMMON_FIELDS, ...(el.kind === "opening" ? OPENING_FIELDS : []),
      ...(kind === "door" ? ["architecture.door_operation"] : kind === "window" ? ["architecture.window_partitioning"] : [])]);
    const values = el.values ?? {};
    for (const key of Object.keys(values)) if (!keys.has(key)) reject(`${el.id} carries the unsupported field "${key}".`);
    const external = values["architecture.is_external"];
    const mark = values.mark;
    if ((external !== undefined && typeof external !== "boolean") || (mark !== undefined && typeof mark !== "string")) reject(`${el.id} has an unreadable external flag or mark.`);
    for (const key of OPENING_FIELDS) {
      const val = values[key];
      if (val !== undefined && (typeof val !== "number" || !Number.isFinite(val) || val < 0)) reject(`${el.id} has an unreadable ${key}.`);
    }
    const operation = values["architecture.door_operation"];
    if (operation !== undefined && (typeof operation !== "string" || !DOOR_OPERATIONS.has(operation))) reject(`${el.id} has door operation "${operation}" outside the IFC4 profile.`);
    const partition = values["architecture.window_partitioning"];
    if (partition !== undefined && (typeof partition !== "string" || !WINDOW_PARTITIONS.has(partition))) reject(`${el.id} has window partitioning "${partition}" outside the IFC4 profile.`);
  }
}

/** Validate the graph before the IFC4 serializer can see it. This is a writer profile, not an external schema validator. */
export function assertIfc4Graph(model: ModelState, graph: StepGraph, warnings: readonly string[], nativeIds: Readonly<Record<string, string>>): void {
  if (warnings.length) reject(warnings[0] ?? "The writer reported a lost record.");
  if (graph.missingReferences().length) reject("The graph has dangling references.");
  const counts = new Map<string, number>();
  const byHandle = new Map<number, StepEntity>();
  const products = new Map<string, number>();
  const systems = new Map<string, number>();
  const grouped = new Map<number, number[]>();
  graph.each((entity, handle) => byHandle.set(handle, entity));
  const readRef = (val: StepValue | undefined) => val && "ref" in val ? val.ref : undefined;
  const deref = (val: StepValue | undefined) => byHandle.get(readRef(val) ?? 0);
  const readText = (val: StepValue | undefined) => val && "str" in val ? val.str : undefined;
  const readList = (val: StepValue | undefined) => val && "list" in val ? val.list : [];
  const checkValue = (v: StepValue, name: string) => {
    if (v !== null && "typed" in v && !DATA_TYPES.has(v.typed)) reject(`${name} uses the unsupported IFC4 value type ${v.typed}.`);
    if (v !== null && "list" in v) v.list.forEach((part) => checkValue(part, name));
  };
  const requireEnum = (v: StepValue | undefined, choices: ReadonlySet<string>, name: string, optional = true) => {
    if (v === null && optional) return;
    if (!v || !("enum" in v) || !choices.has(v.enum)) reject(`${name} carries an enumeration not supported by the IFC4 profile.`);
  };
  graph.each(({ type, attrs }, handle) => {
    if (!Object.hasOwn(IFC4_ARITY, type) || attrs.length !== IFC4_ARITY[type]) reject(`${type} has no supported IFC4 attribute layout.`);
    counts.set(type, (counts.get(type) ?? 0) + 1);
    for (const v of attrs) checkValue(v, type);
    const body = bodyType.get(type);
    if (body) {
      const id = readText(attrs[0]) ?? reject(`${type} is missing its identity.`);
      if (!readRef(attrs[5])) reject(`${type} has no placement.`);
      const shape = deref(attrs[6]);
      const reps = readList(shape?.attrs[2]);
      if (shape?.type !== "IFCPRODUCTDEFINITIONSHAPE" || reps.length !== 1 || readText(deref(reps[0])?.attrs[2]) !== body) reject(`${type} has no supported ${body} body.`);
      products.set(id, handle);
    }
    if (type === "IFCDOOR") requireEnum(attrs[11], DOOR_OPERATIONS, type);
    if (type === "IFCWINDOW") requireEnum(attrs[11], WINDOW_PARTITIONS, type);
    if (type === "IFCDISTRIBUTIONSYSTEM") systems.set(readText(attrs[0]) ?? "", handle);
    if (type === "IFCDISTRIBUTIONPORT" && !readRef(attrs[5])) reject("A service port has no placement.");
    if (type === "IFCGEOGRAPHICELEMENT") requireEnum(attrs[8], TERRAIN_TYPE, type, false);
    if (type === "IFCDUCTFITTING" || type === "IFCPIPEFITTING") requireEnum(attrs[8], BEND_TYPE, type, false);
    if (type === "IFCPIPESEGMENT") requireEnum(attrs[8], PIPE_TYPES, type);
    if (type === "IFCCABLECARRIERSEGMENT") requireEnum(attrs[8], new Set(["CABLETRAYSEGMENT"]), type, false);
    if (type === "IFCCABLECARRIERFITTING") requireEnum(attrs[8], BEND_TYPE, type, false);
    if (type === "IFCCABLESEGMENT") requireEnum(attrs[8], new Set(["BUSBARSEGMENT"]), type, false);
    if (type === "IFCCABLEFITTING") {
      requireEnum(attrs[8], new Set(["USERDEFINED"]), type, false);
      if (readText(attrs[4]) !== "Busway bend coordination envelope") reject("A busway bend must be explicitly named as a coordination envelope.");
    }
    if (type === "IFCRELASSIGNSTOGROUP" && deref(attrs[6])?.type === "IFCDISTRIBUTIONSYSTEM") {
      const group = readRef(attrs[6]) ?? 0;
      if (grouped.has(group)) reject("A system has more than one exported membership record.");
      grouped.set(group, readList(attrs[4]).map((val) => readRef(val) ?? 0));
    }
  });
  const selected = Object.values(model.elements);
  const expected = new Map<string, number>();
  const total = (type: string, n: number) => expected.set(type, n);
  total("IFCWALL", selected.filter((el) => el.kind === "wall").length);
  total("IFCDOOR", selected.filter((el) => el.kind === "opening" && el.openingType === "door").length);
  total("IFCWINDOW", selected.filter((el) => el.kind === "opening" && el.openingType === "window").length);
  total("IFCBUILDINGSTOREY", selected.filter((el) => el.kind === "level").length);
  const openings = (expected.get("IFCDOOR") ?? 0) + (expected.get("IFCWINDOW") ?? 0);
  for (const type of ["IFCOPENINGELEMENT", "IFCRELVOIDSELEMENT", "IFCRELFILLSELEMENT"]) total(type, openings);
  const routes = selected.filter((el) => el.kind === "run_segment" || el.kind === "run_fitting");
  total("IFCDUCTSEGMENT", routes.filter((el) => el.kind === "run_segment" && el.domain === "duct").length);
  total("IFCPIPESEGMENT", routes.filter((el) => el.kind === "run_segment" && el.domain === "pipe").length);
  total("IFCDUCTFITTING", routes.filter((el) => el.kind === "run_fitting" && el.domain === "duct").length);
  total("IFCPIPEFITTING", routes.filter((el) => el.kind === "run_fitting" && el.domain === "pipe").length);
  for (const { profile } of SERVICE_TYPES.values()) {
    if (!profile) continue;
    const related = routes.filter((route) => {
      const row = model.elements[route.systemId];
      return row?.kind === "mep_system" && SERVICE_TYPES.get(row.systemKind)?.profile === profile;
    });
    total(profile.segment, related.filter((el) => el.kind === "run_segment").length);
    total(profile.elbow, related.filter((el) => el.kind === "run_fitting").length);
  }
  total("IFCGEOGRAPHICELEMENT", selected.filter((el) => isTerrain(el.kind)).length);
  total("IFCDISTRIBUTIONSYSTEM", selected.filter((el) => el.kind === "mep_system").length);
  total("IFCDISTRIBUTIONPORT", routes.length * 2);
  total("IFCRELNESTS", routes.length);
  total("IFCRELCONNECTSPORTS", routes.reduce((sum, el) => sum + linksOf(el).length, 0) / 2);
  for (const [type, n] of expected) if ((counts.get(type) ?? 0) !== n) reject(`Expected ${n} ${type} records, found ${counts.get(type) ?? 0}.`);
  const nativeMembers = new Map<string, number[]>();
  for (const el of routes) {
    const ref = products.get(nativeIds[el.id] ?? "") ?? reject(`${el.id} is missing its exported product.`);
    const system = model.elements[el.systemId];
    const profile = system?.kind === "mep_system" ? SERVICE_TYPES.get(system.systemKind)?.profile : undefined;
    if (profile) {
      const entity = byHandle.get(ref);
      const shouldBe = el.kind === "run_segment" ? profile.segment : profile.elbow;
      if (entity?.type !== shouldBe) reject(`${el.id} was not exported as its native pathway class.`);
      if (el.kind === "run_segment") {
        const rep = deref(readList(deref(entity?.attrs[6])?.attrs[2])[0]);
        const solid = deref(readList(rep?.attrs[3])[0]);
        const profileName = deref(solid?.attrs[0])?.type;
        if (solid?.type !== "IFCEXTRUDEDAREASOLID" || profileName !== (profile.open ? "IFCARBITRARYCLOSEDPROFILEDEF" : "IFCRECTANGLEPROFILEDEF")) {
          reject(`${el.id} has no distinct ${profile.open ? "open section" : "rectangular envelope"}.`);
        }
      }
    }
    const members = nativeMembers.get(el.systemId);
    if (members) members.push(ref);
    else nativeMembers.set(el.systemId, [ref]);
  }
  for (const el of selected) {
    if ((["wall", "opening", "level"].includes(el.kind) || isTerrain(el.kind)) && !Object.hasOwn(nativeIds, el.id)) reject(`${el.id} is missing from the exported IFC identity map.`);
    if (isTerrain(el.kind)) {
      const handle = products.get(nativeIds[el.id] ?? "") ?? 0;
      const entity = byHandle.get(handle);
      const reps = readList(deref(entity?.attrs[6])?.attrs[2]);
      const pieces = readList(deref(reps[0])?.attrs[3]);
      if (pieces.length !== terrainFaceCount(el) || pieces.some((ref) => {
        const faceSet = deref(ref);
        const closed = faceSet?.attrs[2];
        return faceSet?.type !== "IFCTRIANGULATEDFACESET" || !closed || !("bool" in closed) || !closed.bool;
      })) reject(`${el.id} does not carry one closed prism for each terrain triangle.`);
    }
    if (el.kind !== "mep_system") continue;
    const handle = systems.get(nativeIds[el.id] ?? "") ?? reject(`${el.id} is missing its exported system.`);
    const enumVal = byHandle.get(handle)?.attrs[6];
    if (!enumVal || !("enum" in enumVal) || enumVal.enum !== SERVICE_TYPES.get(el.systemKind)?.predefinedType) reject(`${el.id} has the wrong IFC4 service type.`);
    const actual = grouped.get(handle) ?? [];
    const wanted = new Set(nativeMembers.get(el.id) ?? []);
    if (actual.length !== wanted.size || new Set(actual).size !== actual.length || actual.some((ref) => !wanted.has(ref))) {
      reject(`${el.id} does not carry its exact native run membership.`);
    }
  }
}
