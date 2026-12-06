/** @jest-environment node */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { CREATE_FEATURE_LINE, decodeFeatureLineRecord, resolveFeatureLinePoints } from "@permitzip/bim-pack-civil";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { apply } from "../src/import/geometry";
import { danglingReferences, exportIfc, GeometryReader, importIfc, lengthScale, readStep, type StepToken } from "../src";

const project = { id: "4cea3173-01b4-4af7-9232-55f05c1d9f15", name: "Synthetic CAD feature line proof" };
const timeStamp = "2026-12-06T00:00:00";
const write = (model: ModelState) => exportIfc({ model, project, timeStamp });

function list(token: StepToken | undefined) {
  if (token?.kind !== "list") throw new Error("Missing STEP list");
  return token.items;
}

function reopened(model: ModelState) {
  const out = write(model);
  const file = readStep(out.text), geo = new GeometryReader(file, lengthScale(file));
  function entity(id: string) {
    const guid = out.report.globalIds[id];
    expect(guid).toBeDefined();
    const row = [...file.entities.values()].find((item) => item.args[0]?.kind === "string" && item.args[0].value === guid);
    if (!row) throw new Error("Missing product " + id);
    expect(row.type).toBe("IFCGEOGRAPHICELEMENT");
    expect(row.args[4]).toEqual({ kind: "string", value: "FEATURE_LINE" });
    expect(row.args[8]).toEqual({ kind: "enum", value: "USERDEFINED" });
    return row;
  }
  function points(id: string, name: string) {
    const row = entity(id);
    expect(row.args[2]).toEqual({ kind: "string", value: name });
    expect(geo.readsLocalPlacement(row.args[5])).toBe(true);
    const frame = geo.placement(row.args[5]);
    const shape = geo.entity(row.args[6]);
    expect(shape?.type).toBe("IFCPRODUCTDEFINITIONSHAPE");
    const [representation, extra] = list(shape?.args[2]);
    expect(extra).toBeUndefined();
    const rep = geo.entity(representation);
    expect(rep?.type).toBe("IFCSHAPEREPRESENTATION");
    expect(rep?.args.slice(1, 3)).toEqual([{ kind: "string", value: "Axis" }, { kind: "string", value: "Curve3D" }]);
    expect(geo.entity(rep?.args[0])?.args[0]).toEqual({ kind: "string", value: "Axis" });
    const [curve] = list(rep?.args[3]);
    const line = geo.entity(curve);
    expect(line?.type).toBe("IFCPOLYLINE");
    return list(line?.args[0]).map((point) => {
      const local = geo.point(point);
      if (!local) throw new Error("Missing point");
      return apply(frame, local);
    });
  }
  expect(danglingReferences(file)).toEqual([]);
  return { out, file, geo, entity, points };
}

beforeAll(() => installFirstPartyAddOns());

it("exports open sloping and closed feature lines as true 3D curves at a nonzero storey", () => {
  const m = twoLevels("feature-curve");
  m.ok({ type: CREATE_FEATURE_LINE, id: "slope", levelId: "L2", role: "swale", name: "Fire access swale", vertices: [
    { xMm: 100, yMm: -200, elevationMm: 5150 },
    { xMm: 1100, yMm: -200, gradePctFromPrev: -2 },
    { xMm: 2100, yMm: -200, elevationMm: 5100 },
  ] });
  m.ok({ type: CREATE_FEATURE_LINE, id: "curb", levelId: "L2", role: "curb_top", name: "Closed curb", closed: true, vertices: [
    { xMm: 2200, yMm: 500, elevationMm: 5105 },
    { xMm: 3000, yMm: 500, elevationMm: 5110 },
    { xMm: 3000, yMm: 1500, elevationMm: 5115 },
  ] });
  const result = reopened(m.head);
  expect(result.points("slope", "Fire access swale")).toEqual([{ x: 100, y: -200, z: 5150 }, { x: 1100, y: -200, z: 5130 }, { x: 2100, y: -200, z: 5100 }]);
  expect(result.points("curb", "Closed curb")).toEqual([{ x: 2200, y: 500, z: 5105 }, { x: 3000, y: 500, z: 5110 }, { x: 3000, y: 1500, z: 5115 }, { x: 2200, y: 500, z: 5105 }]);
  if (process.env.IFC_FEATURE_LINE_PROOF_DIR) writeFileSync(path.join(process.env.IFC_FEATURE_LINE_PROOF_DIR, "native-curves.ifc"), result.out.text);
});

it("leaves unresolved authored elevations and collapsed lines without a false anchor or solid", () => {
  const m = twoLevels("unresolved-feature");
  m.ok({ type: CREATE_FEATURE_LINE, id: "missing", levelId: "L2", role: "swale", name: "Missing surface", vertices: [
    { xMm: 100, yMm: -200, elevationMm: 5150 },
    { xMm: 1100, yMm: -200, relativeToSurfaceId: "absent-surface", elevationMm: 5151 },
  ] });
  m.ok({ type: CREATE_FEATURE_LINE, id: "no-height", levelId: "L2", role: "swale", name: "Unresolved height", vertices: [
    { xMm: 100, yMm: -200, elevationMm: 5150 },
    { xMm: 1100, yMm: -200 },
  ] });
  m.ok({ type: CREATE_FEATURE_LINE, id: "collapsed", levelId: "L2", role: "swale", name: "No curve length", vertices: [
    { xMm: 100, yMm: -200, elevationMm: 5150 },
    { xMm: 100, yMm: -200, elevationMm: 5150 },
  ] });
  const result = reopened(m.head);
  for (const id of ["missing", "no-height", "collapsed"]) {
    expect(result.entity(id).args.slice(5, 7)).toEqual([{ kind: "null" }, { kind: "null" }]);
    expect(result.out.report.warnings).toContainEqual(expect.stringContaining(id + ": this feature line has no resolved 3D curve."));
  }
  expect(result.out.text).not.toContain("'Curve3D'");
});

it("reopens all eight Showcase curves in order without inventing editable civil models", () => {
  const showcase = createShowcaseDemoModel("native-showcase-feature-curves");
  const result = reopened(showcase);
  const axisContexts = [...result.file.entities.values()].filter((row) =>
    row.type === "IFCGEOMETRICREPRESENTATIONSUBCONTEXT" && row.args[0]?.kind === "string" && row.args[0].value === "Axis");
  expect(axisContexts).toHaveLength(1);
  const shapes = [...result.file.entities.values()].filter((row) =>
    row.type === "IFCSHAPEREPRESENTATION" && row.args[1]?.kind === "string" && row.args[1].value === "Axis");
  expect(shapes).toHaveLength(14);
  expect(shapes.every((shape) => result.geo.entity(shape.args[0])?.id === axisContexts[0]?.id)).toBe(true);
  const flex = [...result.file.entities.values()].filter((row) =>
    row.type === "IFCDUCTSEGMENT" && row.args[8]?.kind === "enum" && row.args[8].value === "FLEXIBLESEGMENT");
  expect(flex).toHaveLength(6);
  for (const product of flex) {
    const rep = result.geo.entity(product.args[6]);
    const identifiers = list(rep?.args[2]).map((item) => result.geo.entity(item)?.args[1]);
    expect(identifiers).toEqual([{ kind: "string", value: "Body" }, { kind: "string", value: "Axis" }]);
  }
  const lines = Object.values(showcase.elements).filter((record) => String(record.kind) === "civil.feature_line");
  expect(lines).toHaveLength(8);
  for (const record of lines) {
    const decoded = decodeFeatureLineRecord(record);
    if (!decoded.ok) throw new Error(decoded.reason);
    const line = decoded.featureLine;
    const nativePoints = resolveFeatureLinePoints(line, showcase.elements).map((p) => ({ x: p.xMm, y: p.yMm, z: p.elevationMm }));
    if (line.closed) nativePoints.push(nativePoints[0]!);
    const actual = result.points(record.id, line.name);
    expect(actual).toHaveLength(nativePoints.length);
    actual.forEach((point, i) => {
      const expected = nativePoints[i]!;
      expect(point.x).toBeCloseTo(expected.x, 6);
      expect(point.y).toBeCloseTo(expected.y, 6);
      expect(point.z).toBeCloseTo(expected.z, 6);
    });
  }
  const empty: ModelState = { modelId: "feature-curve-import", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const imported = importIfc(result.out.text, { model: empty, referenceId: "showcase-ref", sourceKey: "showcase-r1", sourceId: "showcase-curve-source", label: "Showcase", disciplines: ["civil"] });
  const lineReport = imported.report.classes.find((entry) => entry.classId === "civil.feature_line");
  expect(lineReport).toMatchObject({ converted: 0, linked: [{ count: 8, reason: expect.stringMatching(/can.t be edited/) }] });
  if (process.env.IFC_FEATURE_LINE_PROOF_DIR) writeFileSync(path.join(process.env.IFC_FEATURE_LINE_PROOF_DIR, "showcase-curves.ifc"), result.out.text);
}, 60_000);
