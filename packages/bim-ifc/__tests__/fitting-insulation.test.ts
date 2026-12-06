/** @jest-environment node */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { asElementId, type BimElement, type RunFitting, type RunSize } from "@permitzip/bim-kernel";
import { danglingReferences, exportIfc, readStep, type ReadEntity } from "../src";
import { ofType, ref, refs, text } from "./a13a-ifc-support";
import { PROJECT_ID, syntheticModel, TIME_STAMP } from "./c5i-model";

const base = { version: 1, authoredRev: {} };
const system = { ...base, id: asElementId("ducts"), kind: "mep_system", name: "Ducts", systemKind: "supply_air", domain: "duct" } as BimElement;
const PROJECT = { id: PROJECT_ID, name: "Synthetic insulated elbow" };
const RECT = { shape: "rect", width: 400, height: 300 } as const;
const ROUND = { shape: "round", diameter: 200 } as const;

function elbow(name: string, size: RunSize, kind: "wrap" | "liner", t: number, plumb: boolean, family = size.shape === "round" ? "duct.elbow.round_smooth" : "duct.elbow.radius"): RunFitting {
  const pos = { x: 4000, y: 1200, z: 2500 };
  return {
    ...base, id: asElementId(name), kind: "run_fitting", fittingType: "elbow", label: name, domain: "duct",
    systemId: asElementId("ducts"), levelId: asElementId("lvl-1"), position: pos,
    family, params: { r_over_w: 1 },
    ports: [
      { id: "a", position: pos, direction: { x: -1, y: 0, z: 0 }, size },
      { id: "b", position: pos, direction: plumb ? { x: 0, y: 0, z: 1 } : { x: 0, y: 1, z: 0 }, size },
    ],
    insulation: { kind, thicknessMm: t, material: "Synthetic insulation" },
  };
}

function examine(out: ReturnType<typeof exportIfc>) {
  const file = readStep(out.text);
  const get = (n: number): ReadEntity => {
    const e = file.entities.get(n);
    if (!e) throw new Error(`No STEP entity #${n}`);
    return e;
  };
  const lookup = (id: string) => {
    const guid = out.report.globalIds[id];
    const host = [...file.entities.values()].find((e) => text(e, 0) === guid);
    if (!host) throw new Error(`No fitting ${id}`);
    const rel = ofType(file, "IFCRELCOVERSBLDGELEMENTS").filter((r) => ref(r, 4) === host.id);
    expect(rel).toHaveLength(1);
    const covers = refs(rel[0]!, 5).map(get);
    expect(covers).toHaveLength(1);
    const cover = covers[0]!;
    expect(cover.args[8]).toEqual({ kind: "enum", value: "INSULATION" });
    return { host, cover };
  };
  const faceSet = (product: ReadEntity) => {
    const rep = get(refs(get(ref(product, 6)), 2)[0] ?? -1);
    const face = get(refs(rep, 3)[0] ?? -1);
    expect(face.type).toBe("IFCTRIANGULATEDFACESET");
    const matrix = (arg: ReadEntity["args"][number] | undefined) => {
      if (arg?.kind !== "list") throw new Error("Missing row data");
      return arg.items.map((row) => {
        if (row.kind !== "list") throw new Error("Missing column data");
        const values = row.items.map((v) => v.kind === "number" ? v.value : NaN);
        expect(values).toHaveLength(3);
        if (!values.every(Number.isFinite)) throw new Error("Nonfinite mesh value");
        return values as [number, number, number];
      });
    };
    return { closed: face.args[2], points: matrix(get(ref(face, 0)).args[0]), faces: matrix(face.args[3]).map((v) => v.map((n) => n - 1)) };
  };
  return { file, get, lookup, faceSet };
}

const exportModel = (records: readonly BimElement[]) => exportIfc({ model: syntheticModel([system, ...records]), project: PROJECT, timeStamp: TIME_STAMP });
const warningFor = (out: ReturnType<typeof exportIfc>, id: string) => out.report.warnings.some((w) => w.startsWith(`${id}: its fitting insulation`) && w.includes("no shape"));

function expectClosed(mesh: ReturnType<ReturnType<typeof examine>["faceSet"]>) {
  expect(mesh.closed).toEqual({ kind: "enum", value: "T" });
  expect(new Set(mesh.points.map((p) => p.join(","))).size).toBe(mesh.points.length);
  const edges = new Map<string, number>();
  let volume6 = 0;
  for (const [i, j, k] of mesh.faces) {
    if (i === undefined || j === undefined || k === undefined) throw new Error("Incomplete triangle");
    const a = mesh.points[i]!, b = mesh.points[j]!, c = mesh.points[k]!;
    volume6 += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    for (const [u, v] of [[i, j], [j, k], [k, i]] as const) {
      const key = `${u}/${v}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  expect(volume6).toBeGreaterThan(0);
  expect([...edges].every(([key, count]) => count === 1 && edges.get(key.split("/").reverse().join("/")) === 1)).toBe(true);
}

it.each([
  ["rect-wrap", RECT, "wrap", false],
  ["rect-liner-up", RECT, "liner", true],
  ["round-wrap-up", ROUND, "wrap", true],
  ["round-liner", ROUND, "liner", false],
] as const)("writes %s with the modeled connector planes and correct inside and outside size", (id, size, kind, plumb) => {
  const t = 25.4;
  const out = exportModel([elbow(id, size, kind, t, plumb)]);
  const { file, get, lookup, faceSet } = examine(out);
  const { host, cover } = lookup(id);
  expect(warningFor(out, id)).toBe(false);
  expect(ref(get(ref(cover, 5)), 0)).toBe(ref(host, 5));
  const mesh = faceSet(cover), original = faceSet(host);
  expectClosed(mesh);
  expect(danglingReferences(file)).toEqual([]);

  const n = size.shape === "rect" ? 4 : 32;
  // First native face is normal to +X and last is normal to +Y or +Z.
  // Source connector frames are at model positions, but the IFC mesh uses the fitting origin.
  const stations = original.points.length / 32;
  const dimension = (points: readonly [number, number, number][], axis: 0 | 1 | 2) => Math.max(...points.map((p) => p[axis])) - Math.min(...points.map((p) => p[axis]));
  for (const [station, normal, width, height] of [[0, 0, 1, 2], [stations - 1, plumb ? 2 : 1, plumb ? 1 : 0, plumb ? 0 : 2]] as const) {
    const source = original.points.slice(station * 32, station * 32 + 32);
    const outer = mesh.points.slice(station * 2 * n, station * 2 * n + n);
    const inner = mesh.points.slice(station * 2 * n + n, station * 2 * n + 2 * n);
    expect([...outer, ...inner].every((p) => Math.abs(p[normal] - source[0]![normal]) < 0.02)).toBe(true);
    for (const axis of [width, height]) {
      expect(dimension(outer, axis)).toBeCloseTo(dimension(source, axis) + (kind === "wrap" ? 2 * t : 0), 2);
      expect(dimension(inner, axis)).toBeCloseTo(dimension(source, axis) - (kind === "liner" ? 2 * t : 0), 2);
    }
  }
  // At the 45-degree station, test the radial thickness as well as both mouths.
  // The axis normal to the 90-degree turn is global Z for a level elbow, Y for a plumb one.
  const middle = Math.floor(stations / 2);
  const midSource = original.points.slice(middle * 32, middle * 32 + 32);
  const midOuter = mesh.points.slice(middle * 2 * n, middle * 2 * n + n);
  const midInner = mesh.points.slice(middle * 2 * n + n, middle * 2 * n + 2 * n);
  const span = (points: readonly [number, number, number][]) => {
    const projections = points.map((p) => Math.SQRT1_2 * (p[0] - p[plumb ? 2 : 1]));
    return Math.max(...projections) - Math.min(...projections);
  };
  expect(Math.abs(span(midOuter) - span(midSource) - (kind === "wrap" ? 2 * t : 0))).toBeLessThan(0.02);
  expect(Math.abs(span(midInner) - span(midSource) + (kind === "liner" ? 2 * t : 0))).toBeLessThan(0.02);
});

it("keeps covering metadata but no shell for unsupported, pinched or collapsed shapes", () => {
  const fittings = [
    elbow("mitred", RECT, "wrap", 25, false, "duct.elbow.mitred"),
    elbow("pinched-wrap", RECT, "wrap", 200, false),
    elbow("blocked-liner", ROUND, "liner", 100, true),
    elbow("below-export-precision", RECT, "wrap", 0.0001, false),
    elbow("open-section", { ...RECT, openWallMm: 10 }, "wrap", 25, false),
  ];
  const out = exportModel(fittings);
  const { file, lookup } = examine(out);
  for (const f of fittings) {
    const { host, cover } = lookup(f.id);
    expect(host.args[6]?.kind).toBe("ref");
    expect(cover.args[6]).toEqual({ kind: "null" });
    expect(warningFor(out, f.id)).toBe(true);
  }
  expect(ofType(file, "IFCQUANTITYLENGTH").filter((e) => text(e, 0) === "Width")).toHaveLength(fittings.length);
  expect(ofType(file, "IFCMATERIAL").some((e) => text(e, 0) === "Synthetic insulation")).toBe(true);
  expect(danglingReferences(file)).toEqual([]);
});

it("writes the six smooth Showcase elbows and names the six hosted taps whose coverings remain geometry-less", () => {
  const model = createShowcaseDemoModel("showcase-fitting-insulation");
  const out = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP });
  const { file, lookup, faceSet } = examine(out);
  const fittings = Object.values(model.elements).filter((f): f is RunFitting => f.kind === "run_fitting" && f.insulation !== undefined);
  const emitted: string[] = [], reported: string[] = [];
  for (const f of fittings) {
    const { cover } = lookup(f.id);
    if (f.fittingType === "elbow") {
      expectClosed(faceSet(cover));
      expect(warningFor(out, f.id)).toBe(false);
      emitted.push(f.id);
    } else {
      expect(f.fittingType).toBe("tap");
      expect(cover.args[6]).toEqual({ kind: "null" });
      expect(warningFor(out, f.id)).toBe(true);
      reported.push(f.id);
    }
  }
  expect(emitted.sort()).toEqual(["ra-main-f1", "ra-main-f2", "ra-main-f3", "ra-main-f4", "sa-main-f1", "sa-main-f2"]);
  expect(reported.sort()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `hvac-flex-${n}-f1`));
  expect(danglingReferences(file)).toEqual([]);
});
