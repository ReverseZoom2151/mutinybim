/**
 * @jest-environment node
 *
 * IFC4 export (`exportIfc({ schema: "IFC4" })`): engineering deliverables and
 * checkers built on IfcOpenShell often require IFC4 ADD2 TC1, and the writer
 * only wrote IFC 4.3. Every IFC 4.3 construct the writer can emit that IFC4
 * lacks (`ifc4-downgrade.ts`) is written as its IFC4 equivalent and named in
 * the report; the default export is unchanged.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { builtinRegistryBuilder, firstPartyServiceRegistry, type ServiceRegistry } from "@permitzip/bim-kernel";
import * as WebIFC from "web-ifc";
import { IFC4X3_ONLY_ENTITIES, IFC4_EQUIVALENT, danglingReferences, exportIfc, readStep, schemaFacts, type IfcExportOptions, type ReadEntity, type StepFile } from "../src";
import { PropertyBag, writeSets } from "../src/properties";
import { StepGraph, serializeStep } from "../src/step";
import { UnitSet } from "../src/units";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { PROJECT_ID, TIME_STAMP, syntheticModel } from "./c5i-model";

const SHOWCASE_PROJECT = { id: "8e4b2d17-3c6a-4f95-b0d1-5a7e9c2f4b31", name: "Showcase" };
const project = { id: PROJECT_ID, name: "Synthetic kitchen", number: "0001" };
const opts = (over: Partial<IfcExportOptions> = {}): IfcExportOptions => ({ model: syntheticModel(), project, timeStamp: TIME_STAMP, ...over });

const FORBIDDEN = new Set(IFC4X3_ONLY_ENTITIES.map((e) => e.toUpperCase()));

function ofType(file: StepFile, type: string): ReadEntity[] {
  return [...file.entities.values()].filter((e) => e.type === type);
}

function named(file: StepFile, type: string, name: string): ReadEntity {
  const hit = ofType(file, type).find((e) => e.args[2]?.kind === "string" && e.args[2].value === name);
  if (!hit) throw new Error(`no ${type} named ${name}`);
  return hit;
}

const word = (e: ReadEntity | undefined, i: number): string | null => {
  const a = e?.args[i];
  return a?.kind === "string" || a?.kind === "enum" ? a.value : null;
};

/** A sound IFC4 file: its header, no IFC 4.3 entity, nothing dangling, and IFC4's attribute counts where 4.3 added one. */
function expectIfc4(text: string): StepFile {
  const file = readStep(text);
  expect(file.schemas).toEqual(["IFC4"]);
  expect(text).toContain("FILE_SCHEMA(('IFC4'));");
  expect(danglingReferences(file)).toEqual([]);
  expect([...new Set([...file.entities.values()].map((e) => e.type))].filter((t) => FORBIDDEN.has(t))).toEqual([]);
  for (const e of ofType(file, "IFCCARTESIANPOINTLIST3D")) expect(e.args).toHaveLength(1);
  for (const e of ofType(file, "IFCDERIVEDUNIT")) expect(e.args).toHaveLength(3);
  for (const e of ofType(file, "IFCANNOTATION")) expect(e.args).toHaveLength(7);
  for (const e of ofType(file, "IFCVIRTUALELEMENT")) expect(e.args).toHaveLength(8);
  return file;
}

describe("IFC4 export of the Showcase", () => {
  const model = createShowcaseDemoModel("showcase");
  const base = { model, project: SHOWCASE_PROJECT, timeStamp: "2026-12-10T00:00:00Z" };
  const ifc4 = exportIfc({ ...base, schema: "IFC4" });

  it("writes FILE_SCHEMA(('IFC4')), no IFC 4.3-only entity, and IfcQuantityCount for plain numbers", () => {
    expect(ifc4.report.schema).toBe("IFC4");
    expect(ifc4.text).toContain("FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');");
    const file = expectIfc4(ifc4.text);
    // The Showcase's fixture units are IfcQuantityNumber in 4.3: IfcQuantityCount (a NUMBER in IFC4) here.
    expect(ofType(file, "IFCQUANTITYCOUNT").length).toBeGreaterThan(0);
  });

  it("opens in web-ifc as an IFC4 model, and every entity in it is one web-ifc's IFC4 schema can read", async () => {
    const api = new WebIFC.IfcAPI();
    await api.Init();
    const id = api.OpenModel(ifc4.bytes, { COORDINATE_TO_ORIGIN: false });
    try {
      expect(api.GetModelSchema(id)).toBe("IFC4");
      const lines = api.GetAllLines(id);
      expect(lines.size()).toBe(readStep(ifc4.text).entities.size);
      // One entity of each type, read through the IFC4 schema's own constructors.
      const seen = new Set<number>();
      for (let i = 0; i < lines.size(); i++) {
        const expressId = lines.get(i);
        const type = api.GetLineType(id, expressId);
        if (seen.has(type)) continue;
        seen.add(type);
        expect(api.GetLine(id, expressId)).toBeDefined();
      }
      expect(seen.size).toBeGreaterThan(50);
    } finally {
      api.CloseModel(id);
    }
  }, 120_000);

  it("leaves the default export as it was: IFC 4.3 ADD2, the same bytes as asking for IFC4X3", () => {
    const plain = exportIfc(base);
    expect(plain.report.schema).toBe("IFC4X3_ADD2");
    expect(plain.text).toContain("FILE_SCHEMA(('IFC4X3_ADD2'));");
    expect(plain.text).toContain("FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');");
    expect(exportIfc({ ...base, schema: "IFC4X3" }).text).toBe(plain.text);
    // The same building: as many entities, the same GlobalIds.
    expect(readStep(ifc4.text).entities.size).toBe(readStep(plain.text).entities.size);
    expect(ifc4.report.globalIds).toEqual(plain.report.globalIds);
  });
});

describe("IFC 4.3 constructs IFC4 lacks", () => {
  it("lists every IFC 4.3 element entity IFC4 has no entity of, and maps each to an instantiable IFC4 one", () => {
    const x3 = schemaFacts("IFC4X3");
    const four = schemaFacts("IFC4");
    for (const name of IFC4X3_ONLY_ENTITIES) {
      if (name === "IfcBuiltSystem" || name === "IfcQuantityNumber") continue;
      expect([name, x3.ifcEntityName(name)]).toEqual([name, name]);
      expect([name, four.ifcEntityName(name)]).toEqual([name, null]);
    }
    // A 4.3-only door operation is not an IFC4 member, so the writer takes it as USERDEFINED with the words beside it.
    expect([x3.statedEnumMembers("OperationType").has("LIFTING_HORIZONTAL"), four.statedEnumMembers("OperationType").has("LIFTING_HORIZONTAL")]).toEqual([true, false]);
    expect(four.ownAttributes("IfcVirtualElement")).toEqual([]);
    for (const [from, to] of Object.entries(IFC4_EQUIVALENT)) {
      expect([from, four.isInstantiableEntity(to.entity)]).toEqual([from, true]);
      if (to.predefinedType) expect([from, four.predefinedTypes(to.entity).has(to.predefinedType)]).toEqual([from, true]);
    }
  });

  it("writes a pack class's IFC 4.3-only entity as its IFC4 equivalent, keeping what it was in ObjectType", () => {
    const registry = builtinRegistryBuilder()
      .addClass({ id: "zz.kerb", label: "Kerbs", discipline: "civil", ifc: { entity: "IfcKerb", typeEntity: "IfcKerbType" }, recognize: { elementKinds: ["wall"] }, source: "library:zz@1" })
      .addClass({ id: "zz.board", label: "Boards", discipline: "electrical", parent: "mep.mechanical_equipment", ifc: { entity: "IfcDistributionBoard", predefinedType: "SWITCHBOARD", typeEntity: "IfcDistributionBoardType" }, recognize: { partCategories: ["mechanical_equipment"] }, source: "library:zz@1" })
      .build();
    const x3 = exportIfc(opts({ registry }));
    // The fixture does write the 4.3 entities by default.
    expect(ofType(readStep(x3.text), "IFCKERB")).toHaveLength(1);
    expect(ofType(readStep(x3.text), "IFCDISTRIBUTIONBOARD").length).toBeGreaterThan(0);
    const r = exportIfc(opts({ registry, schema: "IFC4" }));
    const file = expectIfc4(r.text);
    const kerb = ofType(file, "IFCBUILDINGELEMENTPROXY").find((e) => word(e, 4) === "Kerb");
    expect(kerb).toBeDefined();
    expect(word(kerb, 8)).toBe("USERDEFINED");
    // A member the IFC4 entity has is kept.
    const board = named(file, "IFCELECTRICDISTRIBUTIONBOARD", "AHU-1");
    expect(word(board, 8)).toBe("SWITCHBOARD");
    expect(word(named(file, "IFCELECTRICDISTRIBUTIONBOARDTYPE", "AHU 2000 CFM"), 9)).toBe("SWITCHBOARD");
    expect(r.report.warnings.some((w) => w.startsWith("IFC4 has no IfcKerb; written as IfcBuildingElementProxy: 1 record (wall-1)"))).toBe(true);
    expect(r.report.warnings.some((w) => w.startsWith("IFC4 has no IfcDistributionBoard; written as IfcElectricDistributionBoard"))).toBe(true);
  });

  it("writes a PredefinedType member only IFC 4.3 has as USERDEFINED, the member in ObjectType", () => {
    const registry = builtinRegistryBuilder()
      .addClass({ id: "zz.caisson", label: "Caissons", discipline: "structure", ifc: { entity: "IfcCaissonFoundation", predefinedType: "WELL" }, recognize: { elementKinds: ["wall"] }, source: "library:zz@1" })
      .addClass({ id: "zz.pier_cap", label: "Pier caps", discipline: "structure", parent: "mep.mechanical_equipment", ifc: { entity: "IfcBeam", predefinedType: "PIERCAP" }, recognize: { partCategories: ["mechanical_equipment"] }, source: "library:zz@1" })
      .build();
    const r = exportIfc(opts({ registry, schema: "IFC4" }));
    const file = expectIfc4(r.text);
    const beam = named(file, "IFCBEAM", "AHU-1");
    expect([word(beam, 4), word(beam, 8)]).toEqual(["PIERCAP", "USERDEFINED"]);
    // IfcCaissonFoundation is IFC4's IfcFooting CAISSON_FOUNDATION.
    expect(ofType(file, "IFCFOOTING").map((e) => word(e, 8))).toEqual(["CAISSON_FOUNDATION"]);
    expect(r.report.warnings.some((w) => w.startsWith("IFC4 has no IfcBeam PIERCAP; written as USERDEFINED"))).toBe(true);
  });

  it("writes an IfcBuiltSystem as IfcBuildingSystem, a 4.3-only system or zone type as USERDEFINED", () => {
    const base = firstPartyServiceRegistry();
    const byId = new Map(base.byId);
    const sa = byId.get("supply_air");
    const gw = byId.get("grease_waste");
    if (!sa || !gw) throw new Error("fixture rows missing");
    byId.set("supply_air", { ...sa, ifc: { system: "IfcBuiltSystem", predefinedType: "PRESTRESSING" } });
    byId.set("grease_waste", { ...gw, ifc: { system: "IfcDistributionSystem", predefinedType: "MONITORINGSYSTEM" } });
    const services: ServiceRegistry = { ...base, byId };
    const zonePurposeIfc = (purpose: string) => (purpose === "fire_area" ? { entity: "IfcSpatialZone" as const, predefinedType: "RESERVATION" } : null);
    const x3 = readStep(exportIfc(opts({ services, zonePurposeIfc })).text);
    expect(ofType(x3, "IFCBUILTSYSTEM")).toHaveLength(1);
    const r = exportIfc(opts({ services, zonePurposeIfc, schema: "IFC4" }));
    const file = expectIfc4(r.text);
    const built = named(file, "IFCBUILDINGSYSTEM", "Supply Air 1");
    expect([word(built, 4), word(built, 5)]).toEqual(["PRESTRESSING", "USERDEFINED"]);
    const sys = named(file, "IFCDISTRIBUTIONSYSTEM", "Grease Waste 1");
    expect([word(sys, 4), word(sys, 6)]).toEqual(["MONITORINGSYSTEM", "USERDEFINED"]);
    const zone = named(file, "IFCSPATIALZONE", "Fire area A");
    expect(word(zone, 8)).toBe("USERDEFINED");
    for (const port of ofType(file, "IFCDISTRIBUTIONPORT")) expect(word(port, 9)).not.toBe("MONITORINGSYSTEM");
    expect(r.report.warnings.some((w) => w.startsWith("IFC4 has no IfcBuiltSystem; written as IfcBuildingSystem (PRESTRESSING as USERDEFINED)"))).toBe(true);
    expect(r.report.warnings.some((w) => w.startsWith("IFC4 has no IfcSpatialZone RESERVATION"))).toBe(true);
    expect(r.report.warnings.some((w) => w.startsWith("IFC4 has no distribution system type MONITORINGSYSTEM"))).toBe(true);
  });

  it("writes one-way grid lines as IFC4's IfcAnnotation, which has no PredefinedType", () => {
    const m = twoLevels("ifc4-grid");
    m.ok({ type: "create_element", elementId: "g0", kind: "grid", levelId: "L1", label: "A", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 0, y: 10_000 } } });
    const file = expectIfc4(exportIfc({ model: m.head, project, timeStamp: TIME_STAMP, schema: "IFC4" }).text);
    expect(ofType(file, "IFCANNOTATION")).toHaveLength(1);
  });

  it("writes a plain number quantity as IfcQuantityCount, and leaves out one below zero with a reason", () => {
    const run = (ifc4: boolean): { text: string; dropped: string[] } => {
      const g = new StepGraph();
      const bag = new PropertyBag();
      bag.quantity("Qto_Sample", { kind: "number", name: "Drainage", value: 2.5, unit: "DFU" });
      bag.quantity("Qto_Below", { kind: "number", name: "Offset", value: -1.5, unit: "DFU" });
      const dropped: string[] = [];
      writeSets(g, new UnitSet(), bag, (n) => `guid-${n}`, ifc4 ? { dropped: (name) => dropped.push(name) } : null);
      return { text: serializeStep({ description: [], implementationLevel: "2;1", fileName: "", timeStamp: "", author: [], organization: [], preprocessor: "", originatingSystem: "", authorization: "", schemas: ["IFC4"] }, g), dropped };
    };
    const x3 = run(false);
    expect(x3.text.match(/IFCQUANTITYNUMBER/g)).toHaveLength(2);
    const four = run(true);
    expect(four.text).not.toContain("IFCQUANTITYNUMBER");
    expect(four.text).toContain("IFCQUANTITYCOUNT('Drainage',$,$,2.5,$);");
    // Its set would be empty, which IfcElementQuantity doesn't allow: not written.
    expect(four.text).not.toContain("Qto_Below");
    expect(four.dropped).toEqual(["Offset"]);
  });

  it("refuses a schema it can't write, in words", () => {
    expect(() => exportIfc(opts({ schema: "IFC2X3" as never }))).toThrow('IFC export can write schema "IFC4X3" or "IFC4", not "IFC2X3"');
  });
});
