import type { ReadEntity, StepFile, StepToken } from "@permitzip/bim-ifc";
import { guid, list, PRODUCTS, ref } from "./exchange-semantics.mts";

type Vec3 = readonly [number, number, number];
type Frame = { readonly origin: Vec3; readonly x: Vec3; readonly y: Vec3; readonly z: Vec3 };
const ID: Frame = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const times = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function number(t: StepToken | undefined): number {
  if (t?.kind !== "number" || !Number.isFinite(t.value)) throw new Error("Expected finite IFC number");
  return t.value;
}

function isNull(t: StepToken | undefined): boolean {
  return t?.kind === "null";
}

function tuple(row: ReadEntity, dimensions: 2 | 3): number[] {
  const values = list(row.args[0]).map(number);
  if (values.length !== dimensions) throw new Error("Unexpected IFC vector dimension");
  return values;
}

function triple(row: ReadEntity): Vec3 {
  const [x, y, z] = tuple(row, 3);
  return [x!, y!, z!];
}

function normalized(v: Vec3): Vec3 {
  const length = Math.hypot(...v);
  if (!Number.isFinite(length) || length < 1e-12) throw new Error("Degenerate IFC placement axis");
  return times(v, 1 / length);
}

function linear(frame: Frame, v: Vec3): Vec3 {
  return add(times(frame.x, v[0]), add(times(frame.y, v[1]), times(frame.z, v[2])));
}

function compose(parent: Frame, local: Frame): Frame {
  return {
    origin: add(parent.origin, linear(parent, local.origin)),
    x: linear(parent, local.x),
    y: linear(parent, local.y),
    z: linear(parent, local.z),
  };
}

function metresPerUnit(row: ReadEntity): number {
  if (row.type !== "IFCSIUNIT" || row.args[1]?.kind !== "enum" || row.args[1].value !== "LENGTHUNIT" ||
    row.args[3]?.kind !== "enum" || row.args[3].value !== "METRE") {
    throw new Error("Placement profile supports only metre or millimetre SI length units");
  }
  const prefix = row.args[2];
  if (prefix?.kind === "null") return 1;
  if (prefix?.kind === "enum" && prefix.value === "MILLI") return 0.001;
  throw new Error("Unsupported SI length prefix");
}

function exactlyOne<T>(rows: readonly T[], label: string): T {
  if (rows.length !== 1) throw new Error("Expected one " + label);
  return rows[0]!;
}

function axis(file: StepFile, t: StepToken | undefined): Frame {
  const row = ref(file, t, "IFCAXIS2PLACEMENT3D");
  const origin = triple(ref(file, row.args[0], "IFCCARTESIANPOINT"));
  const z = isNull(row.args[1]) ? ID.z : normalized(triple(ref(file, row.args[1], "IFCDIRECTION")));
  const across = isNull(row.args[2]) ? ID.x : normalized(triple(ref(file, row.args[2], "IFCDIRECTION")));
  const y = normalized(cross(z, across));
  return { origin, x: normalized(cross(y, z)), y, z };
}

function positive(value: number): number {
  if (value <= 0) throw new Error("Expected positive IFC map scale");
  return value;
}

/** Narrow independent STEP measurement. Does not import GeometryReader or kernel transform helpers. */
export function placementEvidence(file: StepFile, select?: ReadonlySet<string>) {
  const rows = [...file.entities.values()];
  const project = exactlyOne(rows.filter((row) => row.type === "IFCPROJECT"), "IfcProject");
  const assignment = ref(file, project.args[8], "IFCUNITASSIGNMENT");
  const length = exactlyOne(list(assignment.args[0]).map((t) => ref(file, t)).filter((unit) =>
    unit.args[1]?.kind === "enum" && unit.args[1].value === "LENGTHUNIT"), "project length unit");
  const metres = metresPerUnit(length);
  const context = exactlyOne(list(project.args[7]).map((token) => ref(file, token)).filter((row) =>
    row.type === "IFCGEOMETRICREPRESENTATIONCONTEXT" && row.args[1]?.kind === "string" && row.args[1].value === "Model"), "Model context");
  if (number(context.args[2]) !== 3) throw new Error("Expected 3D Model context");
  const world = axis(file, context.args[4]);
  const north = isNull(context.args[5]) ? null : (() => {
    const [x, y] = tuple(ref(file, context.args[5], "IFCDIRECTION"), 2);
    const v = normalized([x!, y!, 0]);
    return [v[0], v[1]] as const;
  })();

  const conversionRows = rows.filter((row) => row.type.startsWith("IFCMAPCONVERSION") &&
    row.args[0]?.kind === "ref" && row.args[0].id === context.id);
  const map = conversionRows.length ? (() => {
    const result = exactlyOne(conversionRows, "map conversion for the Model context");
    if (result.type !== "IFCMAPCONVERSION") throw new Error("Unsupported IFC map conversion subtype");
    const crs = ref(file, result.args[1], "IFCPROJECTEDCRS");
    const targetMetres = isNull(crs.args[6]) ? metres : metresPerUnit(ref(file, crs.args[6]));
    // An omitted CRS MapUnit inherits the project length unit; a missing
    // Scale is 1, but never silently guess one side of an explicit map axis.
    let x = ID.x;
    if (!isNull(result.args[5]) || !isNull(result.args[6])) {
      x = normalized([number(result.args[5]), number(result.args[6]), 0]);
    }
    const scale = isNull(result.args[7]) ? 1 : positive(number(result.args[7]));
    const offsetM = times([number(result.args[2]), number(result.args[3]), number(result.args[4])], targetMetres);
    return { offsetM, x, scale, targetMetres };
  })() : null;

  // IfcLocalPlacement chains are bounded here even when references are valid.
  // Compute children using their parent's basis, not by adding offsets.
  const cache = new Map<number, Frame>();
  function resolve(t: StepToken | undefined, depth = 0): Frame {
    if (depth >= 64) throw new Error("IFC local placements form a cycle or exceed 64 levels");
    const row = ref(file, t, "IFCLOCALPLACEMENT");
    const hit = cache.get(row.id);
    if (hit) return hit;
    const parent = isNull(row.args[0]) ? world : resolve(row.args[0], depth + 1);
    const out = compose(parent, axis(file, row.args[1]));
    cache.set(row.id, out);
    return out;
  }

  const products = rows.filter((row) => PRODUCTS.has(row.type) && (!select || select.has(guid(row))));
  const measured = products.map((row) => {
    const globalId = guid(row);
    try {
      const frame = resolve(row.args[5]);
      const sharedOriginM = map ? add(map.offsetM, times(linear({ ...ID, x: map.x, y: cross(ID.z, map.x) }, frame.origin),
        map.scale * map.targetMetres)) : null;
      return { globalId, measured: true as const, originM: times(frame.origin, metres), x: frame.x, z: frame.z, sharedOriginM };
    } catch (error) {
      return { globalId, measured: false as const, reason: error instanceof Error ? error.message : String(error) };
    }
  }).sort((a, b) => a.globalId < b.globalId ? -1 : a.globalId > b.globalId ? 1 : 0);
  return { metres, north, map, measured };
}
