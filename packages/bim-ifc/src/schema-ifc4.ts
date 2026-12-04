import { angleBetween, connectorAccepts, dist3, integrityPortsOf, jointIntegrityIssues, linksOf, partConnector, portInfo, sameSize, type BimElement, type ModelState, type PartInstance, type PartTypeElement, type PortRef, type RunSize } from "@permitzip/bim-kernel";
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
  IFCAIRTERMINAL: 9, IFCAIRTERMINALTYPE: 10, IFCUNITARYEQUIPMENT: 9, IFCUNITARYEQUIPMENTTYPE: 10,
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
const SERVICE_TYPES = new Map([
  ["supply_air", { domain: "duct", predefinedType: "AIRCONDITIONING" }],
  ["heating_water_supply", { domain: "pipe", predefinedType: "HEATING" }],
  ["civil.storm", { domain: "pipe", predefinedType: "STORMWATER" }],
]);
const EQUIPMENT_CLASSES: ReadonlyMap<string, { readonly entity: string; readonly classId: string }> = new Map([
  ["air_terminal", { entity: "IFCAIRTERMINAL", classId: "mep.air_terminal" }],
  ["mechanical_equipment", { entity: "IFCUNITARYEQUIPMENT", classId: "mep.mechanical_equipment" }],
]);
const UNDEFINED_TYPE = new Set(["NOTDEFINED"]);
const PORT_FLOW = new Set(["SOURCE", "SINK", "SOURCEANDSINK", "NOTDEFINED"]);
const SUPPORTED_PORT_DOMAIN = new Set(["DUCT", "PIPE"]);
const SUPPORTED_SYSTEM_TYPE = new Set([...SERVICE_TYPES.values()].map(({ predefinedType }) => predefinedType));

function equipmentType(model: ModelState, part: PartInstance): PartTypeElement {
  const type = model.elements[part.typeId];
  return type?.kind === "part_type" ? type : reject(`${part.id} has no saved native equipment type.`);
}

function validateEquipmentType(el: PartTypeElement): void {
  const def = el.definition;
  if (!EQUIPMENT_CLASSES.has(def.category) || !def.model || def.typeParams.length || def.instanceParams.length
    || Object.keys(def.typeValues).length || def.positions?.length || def.clearances?.length) {
    reject(`${el.id} needs a supported modeled air equipment type without custom settings, positions or clearance data.`);
  }
  if (!def.connectors.length || new Set(def.connectors.map((c) => c.id)).size !== def.connectors.length) {
    reject(`${el.id} needs distinct authored equipment ports.`);
  }
  const positive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;
  for (const c of def.connectors) {
    const cross = c.widthAxis;
    if (c.domain !== "duct" || c.systemKind !== "supply_air" || !c.position.every((x) => typeof x === "number" && Number.isFinite(x))
      || !Math.hypot(...c.direction) || !c.direction.every(Number.isFinite)
      || (c.shape === "round" ? !positive(c.diameter) || cross !== undefined
        : c.shape !== "rect" || !positive(c.width) || !positive(c.height) || c.diameter !== undefined)
      || (cross && (!cross.every(Number.isFinite) || Math.hypot(...cross) === 0
        || Math.abs(cross.reduce((d, x, i) => d + x * (c.direction[i] ?? 0), 0)) > 1e-8 * Math.hypot(...cross) * Math.hypot(...c.direction)))
      || c.endType || c.intake || c.values || c.voltage !== undefined || c.poles !== undefined || c.loadClass || c.continuous !== undefined
      || c.motorHp !== undefined || (c.flow !== undefined && c.flow !== 0)) {
      reject(`${el.id}/${c.id} does not carry a fixed finite supply-air opening and face frame in this IFC4 profile.`);
    }
  }
}

function portKey(ref: { readonly elementId: string; readonly port: string }): string {
  return `${ref.elementId}|${ref.port}`;
}

function jointKey(a: string, b: string): string {
  return [a, b].sort().join("~");
}

function validateJoint(model: ModelState, el: PartInstance | Extract<BimElement, { kind: "run_segment" | "run_fitting" }>, port: string, other: PortRef): void {
  const peer = model.elements[other.elementId];
  const here = { elementId: el.id, port };
  const a = portInfo(model.elements, here);
  const b = portInfo(model.elements, other);
  const absent = () => reject(`${el.id}/${port} is not a reciprocal, coincident and opposed same-size joint on this service and storey.`);
  if (!peer || (peer.kind !== "part" && peer.kind !== "run_segment" && peer.kind !== "run_fitting") || !a || !b
    || b.link?.elementId !== el.id || b.link.port !== port || peer.id === el.id || !Math.hypot(a.direction.x, a.direction.y, a.direction.z)
    || !Math.hypot(b.direction.x, b.direction.y, b.direction.z) || !(angleBetween(a.direction, b.direction) >= 179)) return absent();
  const levelA = model.elements[el.levelId];
  const levelB = model.elements[peer.levelId];
  if (levelA?.kind !== "level" || levelB?.kind !== "level"
    || !(dist3({ ...a.position, z: a.position.z + levelA.elevationMm }, { ...b.position, z: b.position.z + levelB.elevationMm }) <= 0.01)) return absent();
  if (el.kind !== "part" && peer.kind !== "part") {
    if (el.systemId !== peer.systemId || el.levelId !== peer.levelId || !a.size || !b.size || !sameSize(a.size, b.size)) return absent();
  } else if (el.kind === "part" && peer.kind === "part") {
    const left = integrityPortsOf(model.elements, el).find((p) => p.ref.port === port);
    const right = integrityPortsOf(model.elements, peer).find((p) => p.ref.port === other.port);
    if (!left?.profile || !right?.profile || jointIntegrityIssues(left, right).length) return absent();
  } else {
    const part = el.kind === "part" ? el : peer.kind === "part" ? peer : absent();
    const run = el.kind === "part" && peer.kind !== "part" ? peer : el.kind !== "part" ? el : absent();
    const connector = partConnector(part, equipmentType(model, part), el.kind === "part" ? port : other.port)?.connector;
    const runSize = el.kind === "part" ? b.size : a.size;
    const system = model.elements[run.systemId];
    if (!connector || !runSize || system?.kind !== "mep_system" || connector.domain !== run.domain
      || system.systemKind !== connector.systemKind || !connectorAccepts(connector, runSize)) return absent();
  }
}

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
  ["IFCAIRTERMINAL", "Tessellation"], ["IFCUNITARYEQUIPMENT", "Tessellation"],
  ["IFCDUCTFITTING", "Tessellation"], ["IFCPIPEFITTING", "Tessellation"], ["IFCGEOGRAPHICELEMENT", "Tessellation"],
]);
const validSize = (size: RunSize, domain: string): boolean => {
  const positive = (v: number) => Number.isFinite(v) && v > 0;
  return domain === "duct"
    ? size.shape === "rect" ? positive(size.width) && positive(size.height) : size.shape === "round" && positive(size.diameter)
    : size.shape === "pipe" && positive(size.nominalMm);
};

export function assertIfc4Source(model: ModelState): void {
  if (model.connections.length) reject("The native model carries separate equipment connections not covered by this profile.");
  const rows = Object.values(model.elements);
  const routes = rows.filter((el) => el.kind === "run_segment" || el.kind === "run_fitting");
  const usedTypes = new Set(rows.filter((el) => el.kind === "part").map((el) => el.typeId));
  const systemsInUse = new Set(routes.map((el) => el.systemId));
  const levels = rows.filter((el) => el.kind === "level");
  const byName = new Map(levels.map((el) => [el.name, el.id]));
  const byId = new Set<string>(levels.map((el) => el.id));
  if (byName.size !== levels.length || levels.some((level) => typeof level.name !== "string" || !level.name.trim() || !Number.isFinite(level.elevationMm))) {
    reject("Storeys must have unique nonempty names and finite elevations.");
  }
  const storey = (name: string | undefined) => name && (byId.has(name) ? name : byName.get(name));
  if (!rows.some((el) => el.kind === "wall" || el.kind === "part" || el.kind === "run_segment" || isTerrain(el.kind))) reject("The bounded profile needs a supported physical element on a named storey.");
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
    if (el.kind === "part_type") {
      if (!usedTypes.has(el.id)) reject(`${el.id} is an unused equipment type and would be lost from the file.`);
      validateEquipmentType(el);
      continue;
    }
    if (el.kind === "part") {
      const cls = EQUIPMENT_CLASSES.get(equipmentType(model, el).definition.category);
      if (!cls || (el.classId && el.classId !== cls.classId) || !byId.has(el.levelId) || storey(el.partition?.level) !== el.levelId
        || el.planned || el.host || el.planeId || el.curbMm !== undefined || el.positionId || el.intakes || el.clearances
        || Object.keys(el.values ?? {}).length || Object.keys(el.served ?? {}).length || el.feeds?.length
        || ![el.position.x, el.position.y, el.offsetMm, el.rotationDeg].every(Number.isFinite)) {
        reject(`${el.id} is not freely placed native air equipment with a supported type and named storey.`);
      }
      for (const [port, other] of linksOf(el)) validateJoint(model, el, port, other);
      continue;
    }
    if (el.kind === "mep_system") {
      if (!systemsInUse.has(el.id) || SERVICE_TYPES.get(el.systemKind)?.domain !== el.domain
        || el.design || el.fittingDefaults || el.coefficientTable || Object.keys(el.values ?? {}).length) reject(`${el.id} has an unsupported system kind, design settings or no in-scope run members.`);
      continue;
    }
    if (el.kind === "run_segment" || el.kind === "run_fitting") {
      // A route may be indexed by the floor it passes through. Its explicit
      // levelId is the body frame and containment datum used by the writer.
      const system = model.elements[el.systemId];
      if (system?.kind !== "mep_system" || system.domain !== el.domain || !SERVICE_TYPES.has(system.systemKind)
        || !byId.has(el.levelId) || el.insulation) {
        reject(`${el.id} needs an in-scope service and storey, without insulation.`);
      }
      if (el.kind === "run_segment") {
        if (el.flex || el.branches.length || el.flow !== 0 || !validSize(el.size, el.domain) || Object.keys(el.values ?? {}).length
          || !Number.isFinite(dist3(el.start, el.end)) || dist3(el.start, el.end) <= 0) {
          reject(`${el.id} is not a straight solid supported 2-port segment without branches, loads or custom values.`);
        }
      } else if (el.fittingType !== "elbow" || el.host || el.coefficientOverride || el.ports.length !== 2 ||
        new Set(el.ports.map((p) => p.id)).size !== 2 || !el.ports.every((p) => p.link && validSize(p.size, el.domain))) {
        reject(`${el.id} is not a supported two-port elbow joined at both ends.`);
      }
      for (const [port, other] of linksOf(el)) validateJoint(model, el, port, other);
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
export function assertIfc4Graph(model: ModelState, graph: StepGraph, warnings: readonly string[], nativeIds: Readonly<Record<string, string>>, portRefs: ReadonlyMap<string, { readonly ref: { readonly ref: number } }>): void {
  if (warnings.length) reject(warnings[0] ?? "The writer reported a lost record.");
  if (graph.missingReferences().length) reject("The graph has dangling references.");
  const counts = new Map<string, number>();
  const byHandle = new Map<number, StepEntity>();
  const products = new Map<string, number>();
  const systems = new Map<string, number>();
  const grouped = new Map<number, number[]>();
  const nested = new Map<number, number[]>();
  const typed = new Map<number, StepEntity>();
  const joints = new Set<string>();
  const containment = new Map<number, string>();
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
    if (type === "IFCDISTRIBUTIONPORT") {
      if (!readRef(attrs[5])) reject("A service port has no placement.");
      requireEnum(attrs[7], PORT_FLOW, type, false);
      requireEnum(attrs[8], SUPPORTED_PORT_DOMAIN, type, false);
      requireEnum(attrs[9], SUPPORTED_SYSTEM_TYPE, type, false);
    }
    if (["IFCAIRTERMINAL", "IFCUNITARYEQUIPMENT"].includes(type)) requireEnum(attrs[8], UNDEFINED_TYPE, type);
    if (["IFCAIRTERMINALTYPE", "IFCUNITARYEQUIPMENTTYPE"].includes(type)) requireEnum(attrs[9], UNDEFINED_TYPE, type, false);
    if (type === "IFCRELNESTS") {
      const host = readRef(attrs[4]) ?? 0;
      if (nested.has(host)) reject("A product has more than one exported nest.");
      nested.set(host, readList(attrs[5]).map((val) => readRef(val) ?? 0));
    }
    if (type === "IFCRELDEFINESBYTYPE") {
      const definition = deref(attrs[5]) ?? reject("An exported type relation names no type.");
      for (const product of readList(attrs[4])) {
        const handle = readRef(product) ?? 0;
        if (typed.has(handle)) reject("A product has more than one exported type.");
        typed.set(handle, definition);
      }
    }
    if (type === "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
      const spatial = readText(deref(attrs[5])?.attrs[0]) ?? reject("An exported spatial relation has no container.");
      for (const product of readList(attrs[4])) {
        const handle = readRef(product) ?? 0;
        if (containment.has(handle)) reject("A product is contained twice.");
        containment.set(handle, spatial);
      }
    }
    if (type === "IFCRELCONNECTSPORTS") {
      const l = readRef(attrs[4]);
      const r = readRef(attrs[5]);
      if (!l || !r || l === r || byHandle.get(l)?.type !== "IFCDISTRIBUTIONPORT" || byHandle.get(r)?.type !== "IFCDISTRIBUTIONPORT") reject("An exported link needs two distinct native ports.");
      const key = jointKey(String(l), String(r));
      if (joints.has(key)) reject("A native port pair was exported more than once.");
      joints.add(key);
    }
    if (type === "IFCGEOGRAPHICELEMENT") requireEnum(attrs[8], TERRAIN_TYPE, type, false);
    if (type === "IFCDUCTFITTING" || type === "IFCPIPEFITTING") requireEnum(attrs[8], BEND_TYPE, type, false);
    if (type === "IFCPIPESEGMENT") requireEnum(attrs[8], PIPE_TYPES, type);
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
  total("IFCGEOGRAPHICELEMENT", selected.filter((el) => isTerrain(el.kind)).length);
  total("IFCDISTRIBUTIONSYSTEM", selected.filter((el) => el.kind === "mep_system").length);
  const equipment = selected.filter((el) => el.kind === "part");
  for (const cls of EQUIPMENT_CLASSES.values()) {
    const instances = equipment.filter((el) => EQUIPMENT_CLASSES.get(equipmentType(model, el).definition.category)?.entity === cls.entity);
    total(cls.entity, instances.length);
    total(cls.entity + "TYPE", new Set(instances.map((part) => part.typeId)).size);
  }
  total("IFCDISTRIBUTIONPORT", routes.length * 2 + equipment.reduce((sum, part) => sum + equipmentType(model, part).definition.connectors.length, 0));
  total("IFCRELNESTS", routes.length + equipment.length);
  total("IFCRELCONNECTSPORTS", [...routes, ...equipment].reduce((sum, el) => sum + linksOf(el).length, 0) / 2);
  for (const [type, n] of expected) if ((counts.get(type) ?? 0) !== n) reject(`Expected ${n} ${type} records, found ${counts.get(type) ?? 0}.`);
  const nativeMembers = new Map<string, Set<number>>();
  const exactRef = (id: string) => products.get(nativeIds[id] ?? "") ?? reject(`${id} is missing its exported product.`);
  const nativePortRefs = (element: string, port: string) =>
    portRefs.get(portKey({ elementId: element, port }))?.ref.ref ?? reject(`${element}/${port} is missing its exported port.`);
  const memberships = (systemId: string): Set<number> => {
    const existing = nativeMembers.get(systemId);
    if (existing) return existing;
    const fresh = new Set<number>();
    nativeMembers.set(systemId, fresh);
    return fresh;
  };
  for (const el of [...routes, ...equipment]) {
    const ref = exactRef(el.id);
    if (containment.get(ref) !== nativeIds[el.levelId]) reject(`${el.id} was not contained on its native placement storey.`);
    const names = el.kind === "run_segment" ? ["start", "end"]
      : el.kind === "run_fitting" ? el.ports.map((p) => p.id) : equipmentType(model, el).definition.connectors.map((p) => p.id);
    const wanted = names.map((port) => nativePortRefs(el.id, port));
    const actual = nested.get(ref) ?? [];
    if (actual.length !== wanted.length || new Set(actual).size !== actual.length || wanted.some((port) => !actual.includes(port))) {
      reject(`${el.id} does not nest every authored port once.`);
    }
    for (const port of wanted) {
      const portPlacement = deref(byHandle.get(port)?.attrs[5]);
      if (readRef(portPlacement?.attrs[0]) !== readRef(byHandle.get(ref)?.attrs[5])) reject(`${el.id} has a port outside its native placement frame.`);
    }
    for (const [port, other] of linksOf(el)) {
      if (!joints.has(jointKey(String(nativePortRefs(el.id, port)), String(nativePortRefs(other.elementId, other.port))))) {
        reject(`${el.id}/${port} is missing its exact native connection.`);
      }
    }
    if (el.kind !== "part") memberships(el.systemId).add(ref);
    else {
      const nativeType = equipmentType(model, el);
      const cls = EQUIPMENT_CLASSES.get(nativeType.definition.category);
      const ifcType = typed.get(ref);
      if (ifcType?.type !== cls?.entity + "TYPE" || readText(ifcType?.attrs[2]) !== nativeType.definition.typeName) {
        reject(`${el.id} does not carry its declared IFC equipment type.`);
      }
      for (const [, other] of linksOf(el)) {
        const peer = model.elements[other.elementId];
        if (peer?.kind === "run_segment" || peer?.kind === "run_fitting") memberships(peer.systemId).add(ref);
      }
    }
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
    const wanted = nativeMembers.get(el.id) ?? new Set<number>();
    if (actual.length !== wanted.size || new Set(actual).size !== actual.length || actual.some((ref) => !wanted.has(ref))) {
      reject(`${el.id} does not carry its exact native run and equipment membership.`);
    }
  }
}
