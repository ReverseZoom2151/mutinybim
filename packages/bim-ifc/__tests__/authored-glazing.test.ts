/** @jest-environment node */
import { DEFAULT_SETTINGS, type BimElement, type ElementId, type ModelState, type ParamValue } from "@permitzip/bim-kernel";
import { exportIfc, importIfc, readIfcSource, readStep, type ReadEntity, type StepFile } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { ofType, ref, refs, text } from "./a13a-ifc-support";
import { hostModel } from "./i9-fixtures";

const KEY = "architecture.shgc";
const STANDARD = "Pset_DoorWindowGlazingType";
const LEGACY = "Pset_GlazingProperties";
const SHGC = "SolarHeatGainTransmittance";

const named = (file: StepFile, type: string, name: string): ReadEntity | undefined => ofType(file, type).find((entity) => text(entity, 2) === name);
const read = (file: string) => importIfc(file, { model: hostModel(), referenceId: "ref", sourceKey: "glazing", sourceId: "ver", label: "Synthetic glazing", disciplines: ["architecture"] });

function glazingProperty(file: StepFile, entity: ReadEntity | undefined, setName = STANDARD, name = SHGC): ReadEntity | undefined {
  if (!entity) throw new Error("Missing IFC element or type");
  const setIds = entity.type.endsWith("TYPE") ? refs(entity, 5)
    : ofType(file, "IFCRELDEFINESBYPROPERTIES").filter((rel) => refs(rel, 4).includes(entity.id)).map((rel) => ref(rel, 5));
  const set = setIds.map((id) => file.entities.get(id)).find((candidate) => text(candidate, 2) === setName);
  return set ? refs(set, 4).map((id) => file.entities.get(id)).find((candidate) => text(candidate, 0) === name) : undefined;
}

function fixture() {
  const model = twoLevels("synthetic-glazing");
  model.ok({ type: "create_element", elementId: "host", label: "Glazed host wall", levelId: "L1", kind: "wall", values: { [KEY]: 0.39, "architecture.thermal_transmittance": 1.6 }, size: { thicknessMm: 200, heightMm: 3200 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 30_000, y: 0 } } });
  model.ok({ type: "create_element_type", typeId: "window-type", name: "Clear window type", forKinds: ["opening"], values: { [KEY]: 0.61 } });
  const add = (mark: string, s: number, openingType: "door" | "window", value?: ParamValue, typeId?: string) => {
    model.ok({
      type: "create_hosted", elementId: mark, mark, kind: "opening", openingType, hostId: "host", s, side: 1,
      size: { widthMm: 900, heightMm: openingType === "window" ? 1200 : 2100 },
      ...(value !== undefined ? { values: { [KEY]: value } } : {}), ...(typeId ? { typeId } : {}),
    });
  };
  add("W1", 2000, "window", 0.43, "window-type");
  add("W2", 4000, "window", undefined, "window-type");
  add("W3", 6000, "window");
  add("D1", 8000, "door", 0.58);
  add("W4", 10_000, "window", "43%");
  add("W5", 12_000, "window", " ");
  add("W6", 14_000, "window", 1.2);
  return exportIfc({ model: model.head, project: { id: "synthetic-glazing", name: "Sample building" }, timeStamp: "2026-12-01T00:00:00" });
}

function expectFraction(property: ReadEntity | undefined, fraction: number): void {
  expect(property?.type).toBe("IFCPROPERTYSINGLEVALUE");
  expect(property?.args[2]).toMatchObject({ kind: "typed", type: "IFCNORMALISEDRATIOMEASURE", value: { kind: "number", value: fraction } });
  expect(property?.args[3]).toEqual({ kind: "null" }); // A fraction, with no explicit unit.
}

it("writes explicit occurrence and type coefficients into their standard IFC4X3_ADD2 home, not on unrelated or unconfigured objects", () => {
  const out = fixture();
  const file = readStep(out.text);
  expect(file.schemas).toContain("IFC4X3_ADD2");
  expectFraction(glazingProperty(file, named(file, "IFCWINDOWTYPE", "Clear window type")), 0.61);
  expectFraction(glazingProperty(file, named(file, "IFCWINDOW", "W1")), 0.43);
  expectFraction(glazingProperty(file, named(file, "IFCDOOR", "D1")), 0.58);
  for (const mark of ["W2", "W3", "W4", "W5", "W6"]) expect(glazingProperty(file, named(file, "IFCWINDOW", mark))).toBeUndefined();
  expect(glazingProperty(file, named(file, "IFCWINDOW", "W4"), "MutinyBIM_Parameters", KEY)?.args[2]).toMatchObject({ kind: "typed", type: "IFCLABEL", value: { kind: "string", value: "43%" } });
  for (const [type, name] of [["IFCWINDOWTYPE", "Clear window type"], ["IFCWINDOW", "W1"], ["IFCDOOR", "D1"]] as const) {
    expect(glazingProperty(file, named(file, type, name), LEGACY)).toBeUndefined();
  }
  const wall = ofType(file, "IFCWALL").find((entity) => text(entity, 0) === out.report.globalIds.host);
  expect(glazingProperty(file, wall)).toBeUndefined();
  expect(glazingProperty(file, wall, LEGACY)?.args[2]).toMatchObject({ kind: "typed", value: { kind: "number", value: 0.39 } });
  expect(glazingProperty(file, wall, "Pset_WallCommon", "ThermalTransmittance")?.args[2]).toMatchObject({
    kind: "typed", type: "IFCREAL", value: { kind: "number", value: 1.6 },
  });
  expect(out.text).not.toContain("VisibleLightTransmittance");
});

it("reads standard or previously exported nonstandard coefficients into the current numeric field with occurrence precedence", () => {
  const out = fixture();
  const legacy = out.text.replaceAll(STANDARD, LEGACY).replace(/IFCNORMALISEDRATIOMEASURE\((\d+\.\d+)\)/g, "IFCLABEL('$1')");
  for (const input of [out.text, legacy]) {
    const plan = read(input);
    const windows = plan.records.filter((row): row is Extract<BimElement, { kind: "opening" }> => row.kind === "opening");
    const byMark = new Map(windows.map((row) => [row.mark, row.values?.[KEY]]));
    expect(byMark.get("W1")).toBe(0.43);
    expect(byMark.get("W2")).toBe(0.61);
    expect(byMark.get("W3")).toBeUndefined();
    expect(byMark.get("D1")).toBe(0.58);
    for (const mark of ["W4", "W5", "W6"]) expect(byMark.get(mark)).toBeUndefined();

    const model: ModelState = {
      ...hostModel(),
      settings: DEFAULT_SETTINGS,
      elements: { ...hostModel().elements, ...Object.fromEntries(plan.records.map((record) => [record.id, record])) } as Readonly<Record<ElementId, BimElement>>,
    };
    const file = readStep(exportIfc({ model, project: { id: "readback", name: "Sample building" }, timeStamp: "2026-12-01T00:00:00" }).text);
    expectFraction(glazingProperty(file, named(file, "IFCWINDOW", "W1")), 0.43);
    expectFraction(glazingProperty(file, named(file, "IFCWINDOW", "W2")), 0.61);
    expect(glazingProperty(file, named(file, "IFCWINDOW", "W3"))).toBeUndefined();
  }
});


it("does not mistake an explicit unit or a non-ratio standard value for an occurrence coefficient", () => {
  const out = fixture();
  const file = readStep(out.text);
  const property = glazingProperty(file, named(file, "IFCWINDOW", "W1"));
  const unit = ofType(file, "IFCSIUNIT")[0];
  expect(property).toBeDefined();
  expect(unit).toBeDefined();
  const propertyLine = new RegExp("^#" + property?.id + "=.*;\\r?$", "m");
  const wrongUnit = out.text.replace(propertyLine, (line) => line.replace(/,\$\);$/, ",#" + unit?.id + ");"));
  const wrongType = out.text.replace(propertyLine, (line) => line.replace("IFCNORMALISEDRATIOMEASURE", "IFCREAL"));
  for (const input of [wrongUnit, wrongType]) {
    expect(input).not.toBe(out.text);
    const plan = read(input);
    const windows = plan.records.filter((row): row is Extract<BimElement, { kind: "opening" }> => row.kind === "opening");
    const byMark = new Map(windows.map((row) => [row.mark, row.values?.[KEY]]));
    expect(byMark.get("W1")).toBeUndefined();
    expect(byMark.get("W2")).toBe(0.61);
  }
});

const U_KEY = "architecture.thermal_transmittance";
const U_PROP = "ThermalTransmittance";
const U_UNIT_TYPE = "THERMALTRANSMITTANCEUNIT";
const U_MEASURE = "IFCTHERMALTRANSMITTANCEMEASURE";
const WINDOW_COMMON = "Pset_WindowCommon";
const DOOR_COMMON = "Pset_DoorCommon";

function openingUFixture() {
  const model = twoLevels("synthetic-opening-u");
  model.ok({ type: "create_element", elementId: "host", levelId: "L1", kind: "wall", values: { [U_KEY]: 1.6 },
    size: { thicknessMm: 200, heightMm: 3200 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 30_000, y: 0 } } });
  model.ok({ type: "create_element_type", typeId: "rated-window", name: "Rated window type", forKinds: ["opening"], values: { [U_KEY]: 1.25, [KEY]: 0.6 } });
  const put = (mark: string, offset: number, openingType: "door" | "window", u?: ParamValue, typeId?: string) =>
    model.ok({ type: "create_hosted", elementId: mark, mark, kind: "opening", openingType, hostId: "host", s: offset, side: 1,
      size: { widthMm: 900, heightMm: openingType === "window" ? 1200 : 2100 },
      ...(u === undefined ? {} : { values: { [U_KEY]: u } }), ...(typeId ? { typeId } : {}) });
  put("W1", 2500, "window", 1.47, "rated-window");
  put("W2", 5000, "window", undefined, "rated-window");
  put("W3", 7500, "window");
  put("W4", 10_000, "window", 0);
  put("W5", 12_500, "window", "-12");
  put("D1", 15_000, "door", 1.85);
  return exportIfc({ model: model.head, project: { id: "opening-u", name: "Synthetic opening ratings" }, timeStamp: "2026-12-01T00:00:00" });
}

function expectUProperty(property: ReadEntity | undefined, expected: number): void {
  expect(property?.args[2]).toMatchObject({ kind: "typed", type: U_MEASURE, value: { kind: "number", value: expected } });
  expect(property?.args[3]).toEqual({ kind: "null" });
}

const valuesOf = (input: string) => new Map(read(input).records
  .filter((record): record is Extract<BimElement, { kind: "opening" }> => record.kind === "opening")
  .map((record) => [record.mark, record.values]));

function changeStep(source: string, ent: ReadEntity | undefined, transform: (line: string) => string): string {
  if (!ent) throw new Error("Missing step entity");
  const changed = source.replace(new RegExp("^#" + ent.id + "=.*;\\r?$", "m"), transform);
  expect(changed).not.toBe(source);
  return changed;
}

it("puts authored overall opening U-values in the standard class-specific sets with one project thermal unit", () => {
  const out = openingUFixture();
  const file = readStep(out.text);
  const win = named(file, "IFCWINDOW", "W1");
  expectUProperty(glazingProperty(file, win, WINDOW_COMMON, U_PROP), 1.47);
  expectUProperty(glazingProperty(file, named(file, "IFCWINDOWTYPE", "Rated window type"), WINDOW_COMMON, U_PROP), 1.25);
  expectUProperty(glazingProperty(file, named(file, "IFCDOOR", "D1"), DOOR_COMMON, U_PROP), 1.85);
  for (const mark of ["W2", "W3", "W4", "W5"]) {
    expect(glazingProperty(file, named(file, "IFCWINDOW", mark), WINDOW_COMMON, U_PROP)).toBeUndefined();
  }
  expect(glazingProperty(file, win, "Pset_WallCommon", U_PROP)).toBeUndefined();
  expect(glazingProperty(file, win, STANDARD, "ThermalTransmittanceSummer")).toBeUndefined();
  expect(glazingProperty(file, win, STANDARD, "ThermalTransmittanceWinter")).toBeUndefined();
  const project = ofType(file, "IFCPROJECT")[0];
  const assignment = file.entities.get(ref(project!, 8));
  const units = refs(assignment!, 0).map((id) => file.entities.get(id)).filter((unit) => text(unit, 1) === U_UNIT_TYPE);
  expect(units).toHaveLength(1);
  expect(units[0]?.type).toBe("IFCDERIVEDUNIT");
  expect(refs(units[0]!, 0).map((id) => {
    const element = file.entities.get(id);
    return [text(file.entities.get(ref(element!, 0)), 3), element?.args[1]];
  })).toEqual([
    ["WATT", { kind: "number", value: 1 }],
    ["SQUARE_METRE", { kind: "number", value: -1 }],
    ["KELVIN", { kind: "number", value: -1 }],
  ]);
});

it("lands only the exact covered values and preserves them on re-export without inventing glass-only data", () => {
  const { text: input } = openingUFixture();
  const entries = valuesOf(input);
  expect(entries.get("W1")?.[U_KEY]).toBe(1.47);
  expect(entries.get("W2")?.[U_KEY]).toBe(1.25);
  expect(entries.get("W1")?.[KEY]).toBe(0.6);
  expect(entries.get("D1")?.[U_KEY]).toBe(1.85);
  for (const mark of ["W3", "W4", "W5"]) expect(entries.get(mark)?.[U_KEY]).toBeUndefined();

  const plan = read(input);
  const model: ModelState = { ...hostModel(), settings: DEFAULT_SETTINGS,
    elements: { ...hostModel().elements, ...Object.fromEntries(plan.records.map((record) => [record.id, record])) } as Readonly<Record<ElementId, BimElement>> };
  const reparsed = readStep(exportIfc({ model, project: { id: "u-proof", name: "Synthetic opening ratings" }, timeStamp: "2026-12-01T00:00:00" }).text);
  expectUProperty(glazingProperty(reparsed, named(reparsed, "IFCWINDOW", "W1"), WINDOW_COMMON, U_PROP), 1.47);
  expectUProperty(glazingProperty(reparsed, named(reparsed, "IFCWINDOW", "W2"), WINDOW_COMMON, U_PROP), 1.25);
  expectUProperty(glazingProperty(reparsed, named(reparsed, "IFCDOOR", "D1"), DOOR_COMMON, U_PROP), 1.85);
  expect(glazingProperty(reparsed, named(reparsed, "IFCWINDOW", "W3"), WINDOW_COMMON, U_PROP)).toBeUndefined();
});

it("scales a declared thermal unit and lets a valid explicit property unit establish the unit without a project entry", () => {
  const { text: input } = openingUFixture();
  const file = readStep(input);
  const thermal = ofType(file, "IFCDERIVEDUNIT").find((unit) => text(unit, 1) === U_UNIT_TYPE)!;
  const watts = ofType(file, "IFCSIUNIT").find((unit) => text(unit, 3) === "WATT");
  const scaled = changeStep(input, watts, (row) => row.replace(",$,.WATT.", ",.MILLI.,.WATT."));
  expect(valuesOf(scaled).get("W1")?.[U_KEY]).toBe(0.00147);
  expect(valuesOf(scaled).get("W2")?.[U_KEY]).toBe(0.00125);
  const specimen = readIfcSource(scaled, { sourceId: "scaled", label: "Scaled thermal fixture", disciplines: ["architecture"] })
    .products.find((row) => row.tag === "W1");
  expect(specimen?.properties[WINDOW_COMMON]?.[U_PROP]).toBe(1.47);
  expect(specimen?.measuredProperties?.Pset_WallCommon?.[U_PROP]).toEqual({ kind: "thermal_transmittance", value: 0.00147 });

  const project = ofType(file, "IFCPROJECT")[0];
  const assignment = file.entities.get(ref(project!, 8));
  const noProjectUnit = changeStep(input, assignment, (row) => row.replace(new RegExp("#" + thermal.id + ",|,#" + thermal.id + "(?=\\))"), ""));
  const property = glazingProperty(file, named(file, "IFCWINDOW", "W1"), WINDOW_COMMON, U_PROP);
  const explicit = changeStep(noProjectUnit, property, (row) => row.replace(/,\$\);$/, ",#" + thermal.id + ");"));
  expect(valuesOf(explicit).get("W1")?.[U_KEY]).toBe(1.47);
  expect(valuesOf(explicit).get("W2")?.[U_KEY]).toBeUndefined();
});

it("does not turn a wrong measure, wrong unit, dangling unit or glass-only rating into an overall opening U-value", () => {
  const { text: input } = openingUFixture();
  const file = readStep(input);
  const property = glazingProperty(file, named(file, "IFCWINDOW", "W1"), WINDOW_COMMON, U_PROP);
  const length = ofType(file, "IFCSIUNIT").find((unit) => text(unit, 1) === "LENGTHUNIT")!;
  for (const changed of [
    changeStep(input, property, (row) => row.replace(U_MEASURE, "IFCREAL")),
    changeStep(input, property, (row) => row.replace(/,\$\);$/, ",#" + length.id + ");")),
    changeStep(input, property, (row) => row.replace(/,\$\);$/, ",#999999);")),
  ]) {
    const result = valuesOf(changed);
    expect(result.get("W1")?.[U_KEY]).toBeUndefined();
    expect(result.get("W1")?.[KEY]).toBe(0.6);
    expect(result.get("W2")?.[U_KEY]).toBe(1.25);
  }
  const prop = glazingProperty(file, named(file, "IFCDOOR", "D1"), DOOR_COMMON, U_PROP);
  const renamed = changeStep(input, prop, (row) => row.replace(U_PROP, "ThermalTransmittanceWinter")).replaceAll(DOOR_COMMON, STANDARD);
  expect(valuesOf(renamed).get("D1")?.[U_KEY]).toBeUndefined();
});

const VT = "architecture.glazing_visible_transmittance";
const VR = "architecture.glazing_visible_reflectance";
const SU = "architecture.glazing_summer_u_value";
const WU = "architecture.glazing_winter_u_value";
const VT_PROP = "VisibleLightTransmittance";
const VR_PROP = "VisibleLightReflectance";
const SU_PROP = "ThermalTransmittanceSummer";
const WU_PROP = "ThermalTransmittanceWinter";

function opticalFixture() {
  const model = twoLevels("synthetic-optical");
  model.ok({ type: "create_element", elementId: "host", levelId: "L1", kind: "wall", values: { [VT]: 0.8, [SU]: 3.1 },
    size: { thicknessMm: 200, heightMm: 3200 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 30_000, y: 0 } } });
  model.ok({ type: "create_element_type", typeId: "rated-window", name: "Rated window type", forKinds: ["opening"],
    values: { [VT]: 0.66, [VR]: 0.17, [SU]: 1.55, [WU]: 1.43, [U_KEY]: 2.1, [KEY]: 0.4 } });
  model.ok({ type: "create_element_type", typeId: "rated-door", name: "Rated door type", forKinds: ["opening"], values: { [WU]: 2.6 } });
  const put = (mark: string, offset: number, openingType: "door" | "window", values?: Readonly<Record<string, ParamValue>>, typeId?: string) =>
    model.ok({ type: "create_hosted", elementId: mark, mark, kind: "opening", openingType, hostId: "host", s: offset, side: 1,
      size: { widthMm: 900, heightMm: openingType === "window" ? 1200 : 2100 },
      ...(values === undefined ? {} : { values }), ...(typeId ? { typeId } : {}) });
  put("W1", 2500, "window", { [VT]: 0, [SU]: 1.21 }, "rated-window");
  put("W2", 5000, "window", undefined, "rated-window");
  put("W3", 7500, "window", { [U_KEY]: 1.9, [KEY]: 0.41 });
  put("W4", 10_000, "window", { [VT]: 1.2, [VR]: "17%", [SU]: -1, [WU]: 0 });
  put("D1", 12_500, "door", { [VT]: 1, [VR]: 0 }, "rated-door");
  return exportIfc({ model: model.head, project: { id: "opening-optical", name: "Synthetic glazing ratings" }, timeStamp: "2026-12-01T00:00:00" });
}

it("writes explicit visible fractions and glass-only seasonal U-values to the standard glazing set", () => {
  const exported = opticalFixture();
  const file = readStep(exported.text);
  const win = named(file, "IFCWINDOW", "W1");
  const winType = named(file, "IFCWINDOWTYPE", "Rated window type");
  const door = named(file, "IFCDOOR", "D1");
  const doorType = named(file, "IFCDOORTYPE", "Rated door type");
  expectFraction(glazingProperty(file, win, STANDARD, VT_PROP), 0);
  expectFraction(glazingProperty(file, winType, STANDARD, VT_PROP), 0.66);
  expectFraction(glazingProperty(file, winType, STANDARD, VR_PROP), 0.17);
  expectUProperty(glazingProperty(file, win, STANDARD, SU_PROP), 1.21);
  expectUProperty(glazingProperty(file, winType, STANDARD, WU_PROP), 1.43);
  expectFraction(glazingProperty(file, door, STANDARD, VT_PROP), 1);
  expectFraction(glazingProperty(file, door, STANDARD, VR_PROP), 0);
  expectUProperty(glazingProperty(file, doorType, STANDARD, WU_PROP), 2.6);
  expect(glazingProperty(file, win, WINDOW_COMMON, U_PROP)).toBeUndefined(); // whole opening is on the type
  expectUProperty(glazingProperty(file, winType, WINDOW_COMMON, U_PROP), 2.1);
  expect(glazingProperty(file, door, DOOR_COMMON, U_PROP)).toBeUndefined();
  const wall = ofType(file, "IFCWALL").find((entity) => text(entity, 0) === exported.report.globalIds.host);
  for (const prop of [VT_PROP, VR_PROP, SU_PROP, WU_PROP]) {
    expect(glazingProperty(file, wall, STANDARD, prop)).toBeUndefined();
    for (const mark of ["W2", "W3", "W4"]) {
      expect(glazingProperty(file, named(file, "IFCWINDOW", mark), STANDARD, prop)).toBeUndefined();
    }
  }
});

it("imports each glazing property independently and keeps both zero and absent native values", () => {
  const { text: input } = opticalFixture();
  const values = valuesOf(input);
  expect(values.get("W1")).toMatchObject({ [VT]: 0, [VR]: 0.17, [SU]: 1.21, [WU]: 1.43, [U_KEY]: 2.1, [KEY]: 0.4 });
  expect(values.get("W2")).toMatchObject({ [VT]: 0.66, [VR]: 0.17, [SU]: 1.55, [WU]: 1.43, [U_KEY]: 2.1, [KEY]: 0.4 });
  expect(values.get("D1")).toMatchObject({ [VT]: 1, [VR]: 0, [WU]: 2.6 });
  expect(values.get("D1")?.[SU]).toBeUndefined();
  expect(values.get("D1")?.[U_KEY]).toBeUndefined();
  for (const field of [VT, VR, SU, WU]) {
    expect(values.get("W3")?.[field]).toBeUndefined();
    expect(values.get("W4")?.[field]).toBeUndefined();
  }
  expect(values.get("W3")).toMatchObject({ [U_KEY]: 1.9, [KEY]: 0.41 });
});

it("refuses an invalid explicit optical or seasonal occurrence without discarding the other type values", () => {
  const { text: input } = opticalFixture();
  const file = readStep(input);
  const w1 = named(file, "IFCWINDOW", "W1");
  const visible = glazingProperty(file, w1, STANDARD, VT_PROP);
  const summer = glazingProperty(file, w1, STANDARD, SU_PROP);
  const length = ofType(file, "IFCSIUNIT").find((unit) => text(unit, 1) === "LENGTHUNIT")!;
  const bad = changeStep(input, visible, (row) => row.replace(/NORMALISEDRATIOMEASURE\(0\.\)/, "NORMALISEDRATIOMEASURE(1.3)"));
  const unitlessSummer = changeStep(bad, summer, (row) => row.replace(/,\$\);$/, ",#" + length.id + ");"));
  const v = valuesOf(unitlessSummer);
  expect(v.get("W1")?.[VT]).toBeUndefined();
  expect(v.get("W1")?.[SU]).toBeUndefined();
  expect(v.get("W1")).toMatchObject({ [WU]: 1.43, [VR]: 0.17, [U_KEY]: 2.1, [KEY]: 0.4 });
  expect(v.get("W2")).toMatchObject({ [VT]: 0.66, [SU]: 1.55 });
  const wrongMeasure = changeStep(input, visible, (row) => row.replace("IFCNORMALISEDRATIOMEASURE", "IFCREAL"));
  expect(valuesOf(wrongMeasure).get("W1")?.[VT]).toBeUndefined();
  const explicitUnit = changeStep(input, visible, (row) => row.replace(/,\$\);$/, ",#" + length.id + ");"));
  expect(valuesOf(explicitUnit).get("W1")?.[VT]).toBeUndefined();
});
