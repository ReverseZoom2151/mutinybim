/**
 * @jest-environment node
 *
 * #2263: the asset register as a handover workbook's sheets. Same rows as the
 * register, COBie-shaped sheets and columns, MISSING for each value the model
 * doesn't hold (listed again on Gaps), VARIES BY UNIT for a type value its
 * units differ on, and maintenance tasks once per type.
 */
import {
  ASSET_HANDOVER_MISSING,
  ASSET_HANDOVER_VARIES,
  WARRANTY_START_PARAM,
  assetHandoverWorkbook,
  assetRegister,
  withAssetCare,
  type AssetHandoverSheet,
  type BimElement,
  type PartTypeDefinition,
} from "../src";

const typeOf = (familyName: string, category: PartTypeDefinition["category"], typeValues: PartTypeDefinition["typeValues"] = {}, instanceParams: PartTypeDefinition["instanceParams"] = []): PartTypeDefinition => ({
  familyName,
  typeName: "Test",
  category,
  typeParams: Object.keys(typeValues).map((name) => ({ name, label: name, kind: typeof typeValues[name] === "number" ? "number" : "text" })),
  typeValues,
  instanceParams,
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 500], size: [1000, 600, 1000] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});
const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const partEl = (id: string, typeId: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}) =>
  el({ id, kind: "part", typeId, levelId: "L1", position: at, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values: {}, ...extra });
const square = (size: number) => [{ x: 0, y: 0 }, { x: size, y: 0 }, { x: size, y: size }, { x: 0, y: size }];

const AHU = withAssetCare(typeOf("Air handler", "mechanical_equipment", { manufacturer: "Example Air", model_number: "AH-10" }), {
  warrantyStart: "2027-03-01", warrantyYears: 2, expectedLifeYears: 20,
  maintenance: [{ task: "Replace filters", intervalMonths: 3, reference: "O&M 4.2" }, { task: "Check belts", intervalMonths: 12 }],
});
// Each pump has its own model number (an instance value) and its own warranty start.
const PUMP = withAssetCare(typeOf("Pump", "mechanical_equipment", { manufacturer: "Example Pumps" }, [{ name: "model_number", label: "Model", kind: "text" }]), { warrantyYears: 1, warrantyStartPerUnit: true });
const PANEL = typeOf("Panel", "electrical_equipment", { manufacturer: "=HYPERLINK(\"x\")" });

function model(): Record<string, BimElement> {
  const els: BimElement[] = [
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "sp-plant", kind: "space", number: "101", name: "Plant", levelId: "L1", bounds: { kind: "outline", outline: square(10_000) }, origin: { kind: "drawn" } }),
    el({ id: "sys-chw", kind: "mep_system", name: "Chilled water supply", systemKind: "chilled_water_supply", domain: "pipe" }),
    el({ id: "run-1", kind: "run_segment", systemId: "sys-chw", levelId: "L1", start: { x: 0, y: 0 }, end: { x: 1000, y: 0 } }),
    el({ id: "t.ahu", kind: "part_type", definition: AHU }),
    el({ id: "t.pump", kind: "part_type", definition: PUMP }),
    el({ id: "t.panel", kind: "part_type", definition: PANEL }),
    partEl("ahu-1", "t.ahu", { x: 2000, y: 2000 }),
    partEl("ahu-2", "t.ahu", { x: 2500, y: 2000 }),
    partEl("p-1", "t.pump", { x: 4000, y: 2000 }, { values: { [WARRANTY_START_PARAM]: "2027-01-31", model_number: "CP-2" }, links: { inlet: { elementId: "run-1", port: "start" } } }),
    partEl("p-2", "t.pump", { x: 5000, y: 2000 }, { values: { model_number: "CP-3" }, links: { inlet: { elementId: "run-1", port: "end" } } }),
    partEl("lp-1", "t.panel", { x: 50_000, y: 50_000 }),
    partEl("ahu-3", "t.ahu", { x: 0, y: 0 }, { planned: { by: "test" } }),
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

const sheet = (sheets: readonly AssetHandoverSheet[], name: string) => {
  const found = sheets.find((s) => s.name === name);
  if (!found) throw new Error(`no ${name} sheet`);
  return found;
};
const records = (s: AssetHandoverSheet) => s.rows.map((row) => Object.fromEntries(s.columns.map((c, i) => [c, row[i]])));

describe("assetHandoverWorkbook (#2263)", () => {
  const register = assetRegister(model());
  const book = assetHandoverWorkbook(register);

  it("lays the register out in COBie-shaped sheets, Contents first and Gaps last", () => {
    expect(book.profile).toBe("cobie-2.4-shaped");
    expect(book.sheets.map((s) => s.name)).toEqual(["Contents", "Type", "Component", "System", "Job", "Gaps"]);
    for (const s of book.sheets) for (const row of s.rows) expect(row).toHaveLength(s.columns.length);
    expect(book.counts).toEqual({ Type: 3, Component: 5, System: 1, Job: 2, Gaps: register.rows.reduce((n, r) => n + r.missing.length, 0) + 1 });
  });

  it("writes one Component row per register row, in register order, with each value's basis", () => {
    const rows = records(sheet(book.sheets, "Component"));
    expect(rows.map((r) => r.ExtIdentifier)).toEqual(register.rows.map((r) => r.assetId));
    expect(rows.find((r) => r.Name === "P-1")).toEqual({
      Name: "P-1", TypeName: "Pump: Test", Space: "101 Plant", Level: "Level 1", System: "Chilled water supply",
      Manufacturer: "Example Pumps", ModelNumber: "CP-2", WarrantyStartDate: "2027-01-31", WarrantyEndDate: "2028-01-31", ExpectedLife: ASSET_HANDOVER_MISSING,
      ExtIdentifier: "p-1", Missing: "ExpectedLife, Jobs",
      Basis: "Level from unit; Space found in model; System found in model; Manufacturer from type; ModelNumber from unit; WarrantyStartDate from unit; WarrantyEndDate from unit",
    });
    // Nothing the model doesn't hold is blank.
    const panel = rows.find((r) => r.Name === "LP-1")!;
    expect(panel.Space).toBe(ASSET_HANDOVER_MISSING);
    expect(panel.WarrantyEndDate).toBe(ASSET_HANDOVER_MISSING);
  });

  it("writes a type value once when every unit agrees, VARIES BY UNIT when they differ", () => {
    const types = records(sheet(book.sheets, "Type"));
    expect(types.map((t) => t.Name)).toEqual(["Air handler: Test", "Panel: Test", "Pump: Test"]);
    expect(types[0]).toMatchObject({ Manufacturer: "Example Air", ModelNumber: "AH-10", WarrantyDurationParts: 2, ExpectedLife: 20, ComponentCount: 2, ExtIdentifier: "t.ahu" });
    expect(types[2]).toMatchObject({ ModelNumber: ASSET_HANDOVER_VARIES, WarrantyDurationParts: 1, ExpectedLife: ASSET_HANDOVER_MISSING, ComponentCount: 2 });
  });

  it("lists systems with their assets and each type's tasks once, frequency in months", () => {
    expect(records(sheet(book.sheets, "System"))).toEqual([{ Name: "Chilled water supply", Category: "Connected run", ComponentNames: "P-1, P-2", ExtIdentifier: "sys-chw" }]);
    expect(sheet(book.sheets, "Job").rows).toEqual([
      ["Replace filters", "Air handler: Test", 3, "month", "O&M 4.2", "t.ahu#1"],
      ["Check belts", "Air handler: Test", 12, "month", "", "t.ahu#2"],
    ]);
  });

  it("lists every gap with its asset, and the parts not placed yet", () => {
    const gaps = sheet(book.sheets, "Gaps").rows;
    expect(gaps).toContainEqual(["LP-1", "lp-1", "Space", "the model holds no space"]);
    expect(gaps).toContainEqual(["AHU-1", "ahu-1", "System", "the model holds no system"]);
    expect(gaps.at(-1)).toEqual(["ahu-3", "ahu-3", "", "not placed yet, so not in the register"]);
    const contents = sheet(book.sheets, "Contents").rows;
    expect(contents.filter((r) => r[0] === "Summary").map((r) => r[2])).toEqual(register.summary);
    expect(contents.find((r) => r[0] === "Gaps")?.[1]).toBe(gaps.length);
  });

  it("keeps formula-like text as data and gives the same cells for the same register", () => {
    expect(records(sheet(book.sheets, "Type"))[1]?.Manufacturer).toBe("=HYPERLINK(\"x\")");
    expect(assetHandoverWorkbook(assetRegister(model()))).toEqual(book);
  });

  it("still writes every sheet for an empty register", () => {
    const empty = assetHandoverWorkbook(assetRegister(model(), { categories: [] }));
    expect(empty.counts).toEqual({ Type: 0, Component: 0, System: 0, Job: 0, Gaps: 0 });
    expect(sheet(empty.sheets, "Contents").rows.some((r) => r[2] === "No placed part matches the register's filter.")).toBe(true);
  });
});
