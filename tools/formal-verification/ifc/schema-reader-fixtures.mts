import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readStep, type ReadEntity } from "@permitzip/bim-ifc";
import { IfcAPI } from "web-ifc";
import { exportFixture } from "./fixture.mts";

const schema = "IFC4X3_ADD2";
const toleranceM = 0.001;
const scaleM = 0.001;
const checker = fileURLToPath(new URL("check-schema-readers.py", import.meta.url));
const kinds = ["IFCWALL", "IFCDOOR"] as const;
type V3 = readonly [number, number, number];
type Frame = { readonly originM: V3; readonly axes: readonly [V3, V3, V3] };
type Snapshot = Frame & { readonly id: string; readonly kind: string; readonly minM: V3; readonly maxM: V3 };
type ShapeReport = { readonly schema: string; readonly lengthScaleM: number; readonly objects: readonly Snapshot[] };
type Row = Record<string, unknown>;
const identity: Frame = { originM: [0, 0, 0], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] };

function xyz(x: number, y: number, z: number): V3 {
  assert([x, y, z].every(Number.isFinite), "expected three finite coordinates");
  return [x, y, z];
}

const add = (a: V3, b: V3): V3 => xyz(a[0] + b[0], a[1] + b[1], a[2] + b[2]);
const times = (a: V3, k: number): V3 => xyz(a[0] * k, a[1] * k, a[2] * k);
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => xyz(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
function unit(a: V3): V3 {
  const length = Math.hypot(...a);
  assert(length > 0);
  return times(a, 1 / length);
}

function row(value: unknown): Row {
  assert(value && typeof value === "object" && !Array.isArray(value), "missing IFC object");
  return value as Row;
}

function ref(v: unknown): number {
  const value = row(v).value;
  assert(typeof value === "number" && Number.isInteger(value) && value > 0, "missing IFC reference");
  return value;
}

function vector(v: unknown): V3 {
  assert(Array.isArray(v) && v.length === 3, "only three-dimensional placements are supported");
  const [x, y, z] = v.map((p: unknown) => row(p).value);
  assert(typeof x === "number" && typeof y === "number" && typeof z === "number");
  return xyz(x, y, z);
}

async function webSnapshot(bytes: Uint8Array): Promise<ShapeReport> {
  const api = new IfcAPI();
  await api.Init(undefined, true);
  assert.equal(api.GetVersion(), "0.0.81");
  const model = api.OpenModel(bytes, { COORDINATE_TO_ORIGIN: false });
  assert(model >= 0, "web-ifc couldn't open the IFC");
  try {
    const line = (id: number) => row(api.GetLine(model, id));
    const requireType = (id: number, name: string) => {
      assert.equal(api.GetNameFromTypeCode(api.GetLineType(model, id)).toUpperCase(), name);
      return line(id);
    };
    const idsOf = (name: string) => api.GetLineIDsWithType(model, api.GetTypeCodeFromName(name), false);
    const assignments = idsOf("IFCUNITASSIGNMENT");
    assert.equal(assignments.size(), 1);
    const units = line(assignments.get(0)).Units;
    assert(Array.isArray(units));
    const lengthUnits = units.map(ref).filter((id) => row(line(id).UnitType).value === "LENGTHUNIT");
    assert.equal(lengthUnits.length, 1);
    const length = requireType(lengthUnits[0]!, "IFCSIUNIT");
    assert.equal(row(length.Prefix).value, "MILLI");
    assert.equal(row(length.Name).value, "METRE");

    function frame(id: number, visited = new Set<number>()): Frame {
      assert(visited.size < 24 && !visited.has(id), "unsupported placement chain");
      visited.add(id);
      const placement = requireType(id, "IFCLOCALPLACEMENT");
      const relative = requireType(ref(placement.RelativePlacement), "IFCAXIS2PLACEMENT3D");
      const parent = placement.PlacementRelTo == null ? identity : frame(ref(placement.PlacementRelTo), visited);
      const rawOrigin = vector(requireType(ref(relative.Location), "IFCCARTESIANPOINT").Coordinates);
      const direction = (value: unknown, fallback: V3) => value == null ? fallback : vector(requireType(ref(value), "IFCDIRECTION").DirectionRatios);
      const z = unit(direction(relative.Axis, [0, 0, 1]));
      const xRaw = direction(relative.RefDirection, [1, 0, 0]);
      const x = unit(add(xRaw, times(z, -dot(xRaw, z))));
      const y = cross(z, x);
      const orient = ([i, j, k]: V3) => add(add(times(parent.axes[0], i), times(parent.axes[1], j)), times(parent.axes[2], k));
      return { originM: add(parent.originM, orient(times(rawOrigin, scaleM))), axes: [orient(x), orient(y), orient(z)] };
    }

    const objects: Snapshot[] = [];
    for (const kind of kinds) {
      const ids = idsOf(kind);
      for (let i = 0; i < ids.size(); i++) {
        const expressId = ids.get(i);
        const product = requireType(expressId, kind);
        const id = row(product.GlobalId).value;
        assert(typeof id === "string" && id.length === 22);
        const mesh = api.GetFlatMesh(model, expressId);
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let n = 0; n < mesh.geometries.size(); n++) {
          const part = mesh.geometries.get(n);
          const geom = api.GetGeometry(model, part.geometryExpressID);
          try {
            const vertices = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
            const indices = api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
            const m = part.flatTransformation;
            for (const index of indices) {
              const off = index * 6;
              const [x, y, z] = xyz(vertices[off]!, vertices[off + 1]!, vertices[off + 2]!);
              const meshWorld = (j: number) => m[j]! * x + m[j + 4]! * y + m[j + 8]! * z + m[j + 12]!;
              // web-ifc mesh coordinates are metres, Y up. IFC world coordinates are Z up.
              xyz(meshWorld(0), -meshWorld(2), meshWorld(1)).forEach((value, j) => {
                min[j] = Math.min(min[j]!, value);
                max[j] = Math.max(max[j]!, value);
              });
            }
          } finally { geom.delete(); }
        }
        const minM = xyz(min[0]!, min[1]!, min[2]!);
        const maxM = xyz(max[0]!, max[1]!, max[2]!);
        assert(minM.every((value, j) => value < maxM[j]!), "product needs a positive three-dimensional envelope");
        objects.push({ id, kind, ...frame(ref(product.ObjectPlacement)), minM, maxM });
      }
    }
    return { schema: api.GetModelSchema(model), lengthScaleM: scaleM, objects };
  } finally { api.CloseModel(model); }
}

function closeVector(a: V3, b: V3, tolerance: number, label: string) {
  assert(a.length === 3 && b.length === 3 && a.every((value, i) => Math.abs(value - b[i]!) <= tolerance),
    `${label}: ${JSON.stringify(a)} vs ${JSON.stringify(b)} (tolerance ${tolerance})`);
}

function agree(a: ShapeReport, b: ShapeReport) {
  assert.equal(a.schema, schema);
  assert.equal(b.schema, schema);
  assert.equal(a.lengthScaleM, b.lengthScaleM);
  const keyed = (report: ShapeReport) => {
    assert.equal(report.objects.length, 2);
    assert.deepEqual(report.objects.map((object) => object.kind).sort(), [...kinds].sort());
    const map = new Map(report.objects.map((object) => [object.id, object]));
    assert.equal(map.size, report.objects.length, "unique product identity in each reader");
    return map;
  };
  const first = keyed(a), second = keyed(b);
  for (const [id, left] of first) {
    const right = second.get(id);
    assert(right, `missing ${id} in either reader`);
    assert.equal(left.kind, right.kind);
    for (const key of ["originM", "minM", "maxM"] as const) closeVector(left[key], right[key], toleranceM, `${id} ${key}`);
    for (const i of [0, 1, 2] as const) closeVector(left.axes[i], right.axes[i], 1e-8, `${id} axis ${i}`);
  }
}

async function run(python: string, output: string) {
  mkdirSync(output);
  const save = (path: string, text: string) => {
    writeFileSync(join(output, path), text, { encoding: "utf8", flag: "wx" });
    return { path, sha256: createHash("sha256").update(text).digest("hex") };
  };
  const original = exportFixture().text;
  const file = readStep(original);
  const one = (type: string): ReadEntity => {
    const rows = [...file.entities.values()].filter((entity) => entity.type === type);
    assert.equal(rows.length, 1, `fixture requires exactly one ${type}`);
    return rows[0]!;
  };
  const getRef = (entity: ReadEntity, attribute: number) => {
    const arg = entity.args[attribute];
    assert(arg?.kind === "ref");
    return arg.id;
  };
  const get = (id: number, type: string) => {
    const entity = file.entities.get(id);
    assert(entity?.type === type);
    return entity;
  };
  const rewrite = (id: number, change: (line: string) => string) => {
    const pattern = new RegExp(`^#${id}=.*;`, "m");
    const next = original.replace(pattern, change);
    assert.notEqual(next, original, `control didn't change entity ${id}`);
    return next;
  };

  const wall = one("IFCWALL"), voidRel = one("IFCRELVOIDSELEMENT");
  // Change only the host reference to a class outside the attribute's schema type.
  const wrongHost = rewrite(voidRel.id, (line) => line.replace(`,#${wall.id},`, `,#${one("IFCPROJECT").id},`));
  // USERDEFINED is a legal enum, but requires ObjectType by the wall's EXPRESS rule.
  assert.equal(wall.args[4]?.kind, "null");
  const wrongRule = rewrite(wall.id, (line) => line.replace(/,\$\);$/, ",.USERDEFINED.);"));
  const storey = one("IFCBUILDINGSTOREY");
  const placement = get(getRef(storey, 5), "IFCLOCALPLACEMENT");
  const relative = get(getRef(placement, 1), "IFCAXIS2PLACEMENT3D");
  const moved = rewrite(getRef(relative, 0), (line) => line.replace("((0.,0.,0.))", "((250.,-750.,1200.))"));
  const cases = [
    { stem: "native", text: original, expected: null },
    { stem: "translated-parent", text: moved, expected: null },
    { stem: "wrong-host-type", text: wrongHost, expected: { type: "schema", attribute: "RelatingBuildingElement" } },
    { stem: "userdefined-without-object-type", text: wrongRule, expected: { type: "entity_rule", attribute: "IfcWall.CorrectPredefinedType" } },
  ];
  const schemaArtifacts = [], readerArtifacts = [], readerRuns: ShapeReport[] = [];
  let version = "";
  for (const item of cases) {
    const artifact = save(`${item.stem}.ifc`, item.text);
    schemaArtifacts.push(artifact);
    const command = (mode: string, status: number) => {
      const proc = spawnSync(python, [checker, mode, join(output, artifact.path)], { encoding: "utf8", timeout: 90_000, maxBuffer: 8 * 1024 * 1024 });
      if (proc.error) throw proc.error;
      assert.equal(proc.status, status, `${item.stem}: ${proc.stderr}\n${proc.stdout}`);
      return JSON.parse(proc.stdout);
    };
    const checked = command("schema", item.expected ? 1 : 0) as { schema: string; version: string; findings: { type?: string; attribute?: string }[] };
    version = checked.version;
    assert.equal(checked.schema, schema);
    const expected = item.expected;
    if (expected) assert(checked.findings.some(({ type, attribute }) => type === expected.type && attribute === expected.attribute), JSON.stringify(checked));
    else {
      assert.deepEqual(checked.findings, []);
      const left = command("readers", 0) as ShapeReport;
      const right = await webSnapshot(Buffer.from(item.text, "utf8"));
      agree(left, right);
      readerRuns.push(right);
      readerArtifacts.push(artifact, save(`${item.stem}.readers.json`, JSON.stringify({ ifcopenshell: left, webIfc: right }, null, 2) + "\n"));
    }
    schemaArtifacts.push(save(`${item.stem}.schema.json`, JSON.stringify(checked, null, 2) + "\n"));
  }
  const [baseline, translated] = readerRuns;
  assert(baseline && translated);
  for (const before of baseline.objects) {
    // Independent dimensions from the authored fixture, not from either parser.
    const wall = before.kind === "IFCWALL";
    closeVector(before.originM, wall ? [0, 0, 0] : [1.5, 0, 0], toleranceM, `${before.kind} fixture origin`);
    closeVector(before.minM, wall ? [0, -0.1, 0] : [1.05, -0.1, 0], toleranceM, `${before.kind} fixture minimum`);
    closeVector(before.maxM, wall ? [6, 0.1, 3] : [1.95, 0.1, 2.1], toleranceM, `${before.kind} fixture maximum`);
    const after: Snapshot | undefined = translated.objects.find(({ id }) => id === before.id);
    assert(after);
    assert.equal(before.kind, after.kind);
    for (const key of ["originM", "minM", "maxM"] as const) {
      closeVector(add(before[key], [0.25, -0.75, 1.2]), after[key], toleranceM, `${before.kind} expected storey translation of ${key}`);
    }
  }
  // Same valid file format, different placement. It must not be accepted as agreement.
  assert.throws(() => agree(baseline, translated), /originM/);
  const evidence = {
    format: "mutinybim-verification/v1",
    sourceRevision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    checks: [
      { item: 64, id: "ifc-schema-and-express-controls", method: "fixture-validated", outcome: "pass",
        scope: "IfcOpenShell schema and EXPRESS rules on two synthetic IFC4X3_ADD2 specimens and two deliberately invalid controls.",
        assumptions: ["Not a delivery requirement, geometry certification, or claim of complete EXPRESS implementation."],
        tool: { name: "IfcOpenShell", version }, artifacts: schemaArtifacts },
      { item: 74, id: "ifc-independent-reader-agreement", method: "fixture-validated", outcome: "pass",
        scope: "Matched IFC wall and door identity and class, local placement frame origins and axes, and world AABBs in two synthetic specimens.",
        assumptions: ["Millimetre IFC4X3_ADD2, local 3D placements, translation control, 1 mm tolerance for tessellated envelopes and origins. This does not compare triangle topology or all IFC geometries."],
        tool: { name: "IfcOpenShell and web-ifc", version: `${version} / 0.0.81` }, artifacts: readerArtifacts },
    ],
  };
  save("evidence.json", JSON.stringify(evidence, null, 2) + "\n");
  console.log("Verified 4 schema controls and 2 two-reader specimens; wrong-file pairing refused.");
}

const [, , python, output] = process.argv;
if (process.argv.length !== 4 || !python || !output) {
  console.error("Usage: node --import tsx schema-reader-fixtures.mts <python-with-ifcopenshell-0.9.0> <new-output-directory>");
  process.exitCode = 2;
} else {
  try { await run(python, output); } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
