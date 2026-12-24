/**
 * @jest-environment node
 *
 * IFC of chosen pieces (#2382): an `elements` scope writes exactly the chosen slabs and run segments, their storeys
 * and the site, read back by the importer's own reader, and a whole-model export through the format point stays
 * byte-identical to `exportIfc`. Anything the slice can't write is refused in words before a byte is written.
 *
 * Fails on main: the IFC target takes the whole model only, so every `elements` scope is refused.
 */
import { IFC_CHOSEN_SAMPLES, createShowcaseDemoModel, showcaseIfcChosenRows } from "@permitzip/bim-first-party/seed";
import { asElementId, type BimElement, type ImportProduct, type ModelState } from "@permitzip/bim-kernel";
import { ExportTargetError, exportTo } from "@permitzip/bim-kernel/formats";
import { danglingReferences, entityCounts, exportIfc, readIfcSource, readStep, rootedEntities } from "../src";

const project = { id: "proj-chosen", name: "Showcase", number: "SC-1" };
const TIME_STAMP = "2026-12-24T00:00:00Z";
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

let model: ModelState;
let full: ReturnType<typeof exportIfc>;
beforeAll(() => {
  model = createShowcaseDemoModel("ifc-chosen");
  full = exportIfc({ model, project, timeStamp: TIME_STAMP });
}, 240_000);

const chosen = (ids: readonly string[], on: ModelState = model) =>
  exportTo("ifc", { model: on, project, timeStamp: TIME_STAMP, scope: { kind: "elements", ids: ids.map(asElementId) } });

it("writes a whole model through the format point byte for byte as exportIfc does", () => {
  const via = exportTo("ifc", { model, project, timeStamp: TIME_STAMP, scope: { kind: "model" } });
  expect(decode(via.bytes)).toBe(full.text);
});

it.each(IFC_CHOSEN_SAMPLES.map((s) => [s.name, s] as const))("writes the %s sample as G-926 says: its pieces, their storey and the site", (_name, sample) => {
  const out = chosen(sample.elements);
  const text = decode(out.bytes);
  const file = readStep(text);
  expect(danglingReferences(file)).toEqual([]);
  const counts = entityCounts(file);
  expect(counts.IFCSITE).toBe(1);
  expect(counts.IFCBUILDINGSTOREY).toBe(1);
  expect(counts.IFCSLAB).toBe(1);
  expect(counts.IFCSPACE ?? 0).toBe(0);
  expect(counts.IFCWALL ?? 0).toBe(0);
  // The products are the chosen ones, with the GlobalIds a whole-model export gives them. A segment brings its two
  // ports and the group it belongs to; neither is a product of the building.
  const ids = full.report.globalIds;
  const products = rootedEntities(file).filter((e) => !/^IFC(PROJECT|SITE|BUILDING|BUILDINGSTOREY|REL.*|.*TYPE|PROPERTYSET|ELEMENTQUANTITY|COVERING|DISTRIBUTIONPORT|GROUP)$/.test(e.type));
  expect(products.map((e) => e.globalId).sort()).toEqual(sample.elements.map((id) => ids[id]).sort());
  if (sample.name === "studio") {
    expect(counts.IFCDUCTSEGMENT).toBe(1);
    expect(counts.IFCCOVERING).toBe(1);
  } else {
    expect(counts.IFCCABLECARRIERSEGMENT).toBe(1);
    expect(counts.IFCCOVERING ?? 0).toBe(0);
  }
  expect(counts.IFCDISTRIBUTIONPORT).toBe(2);
  expect(out.row.summary).toMatch(/^2 chosen products.* on 1 storey, with the site/);
  // The sheet's rows are these files.
  expect(showcaseIfcChosenRows().find((r) => r.file === `${sample.name}-sample.ifc`)?.chosen).toBe(sample.elements.join(", "));
}, 120_000);

/**
 * What a smaller file can say the same way. Its storey has its own GlobalId, and what the piece joins is not in it: the
 * neighbours its ports connect to, the taps other runs make into it, and the system that groups them. The piece's own
 * two ends are compared on their own.
 */
const comparable = (p: ImportProduct | undefined) => p && { ...p, storeyId: undefined, ports: undefined, groupIds: undefined };
const ends = (p: ImportProduct | undefined) => p?.ports.filter((port) => port.name === "Start" || port.name === "End").map((port) => ({ ...port, connectedTo: undefined }));

it("reads back each chosen piece as the importer reads it from a whole-model file", () => {
  const read = (text: string) => readIfcSource(text, { sourceId: "chosen", label: "Chosen", disciplines: ["architecture"] });
  const whole = new Map(read(full.text).products.map((p) => [p.sourceId, p]));
  for (const sample of IFC_CHOSEN_SAMPLES) {
    const part = read(decode(chosen(sample.elements).bytes));
    expect(part.storeys.map((s) => [s.name, s.elevationMm])).toEqual([["Level 1", 0]]);
    for (const id of sample.elements) {
      const guid = full.report.globalIds[id];
      const mine = part.products.find((p) => p.sourceId === guid);
      const theirs = guid ? whole.get(guid) : undefined;
      expect(mine).toBeDefined();
      expect(comparable(mine)).toEqual(comparable(theirs));
      expect(ends(mine)).toEqual(ends(theirs));
      expect(mine?.groupIds.every((g) => theirs?.groupIds.includes(g))).toBe(true);
    }
  }
}, 240_000);

describe("refuses in words and writes nothing", () => {
  const refused = (ids: readonly string[], on?: ModelState) => {
    let error: unknown;
    try {
      chosen(ids, on);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(ExportTargetError);
    return (error as Error).message;
  };

  it("an empty list, an unknown id, a level and a wall", () => {
    expect(refused([])).toMatch(/Select one or more slab or run segment ids for IFC\. Nothing was written\./);
    const wall = Object.values(model.elements).find((e) => e.kind === "wall")!;
    for (const bad of ["no-such-id", "L1", wall.id]) {
      expect(refused(["slab-dh-l1", bad])).toBe(`IFC can write chosen slabs and run segments only, for now. "${bad}" is not one. Nothing was written.`);
    }
  });

  it("a copy inside a repeated group", () => {
    const groupId = "grp-ifc-chosen-typical";
    const slab = model.elements["slab-dh-l1"]!;
    const group = { id: groupId, kind: "organization", entry: { type: "group", name: "Typical bay", typical: { basePoint: { x: 0, y: 0 }, copies: [{ id: "copy-1", offset: { x: 1000, y: 0 }, rotationDeg: 0 }] } } } as unknown as BimElement;
    const repeated: ModelState = { ...model, elements: { ...model.elements, [groupId]: group, [slab.id]: { ...slab, groupId } } };
    expect(refused([slab.id], repeated)).toMatch(/"slab-dh-l1" is a copy inside a repeated group\..*Nothing was written\./);
  });

  it("a chosen slab with no shape to write", () => {
    const slab = model.elements["slab-dh-l1"]!;
    const flat: ModelState = { ...model, elements: { ...model.elements, [slab.id]: { ...slab, outline: [] } as BimElement } };
    expect(refused([slab.id], flat)).toBe(`IFC could not write "slab-dh-l1". Nothing was written.`);
  });

  it("a piece with no valid level", () => {
    const seg = model.elements["show-hall-tray-s1"]!;
    const lost: ModelState = { ...model, elements: { ...model.elements, [seg.id]: { ...seg, levelId: asElementId("gone") } as BimElement } };
    expect(refused(["slab-dh-l1", seg.id], lost)).toBe(`"show-hall-tray-s1" has no valid level. Put it on a level, then export again. Nothing was written.`);
  });
});
