/**
 * @jest-environment node
 *
 * #258 item 6: a part was written as its category's one IFC class. Every
 * pipe accessory was an `IfcValve` and every plumbing fixture an
 * `IfcSanitaryTerminal`, with no `PredefinedType`: in the showcase, meters,
 * pumps, tanks and drains were valves, and water heaters were sanitary
 * terminals. A part of a category's built-in class is now written as what its
 * type says it is (its starter connection type, its water heater kind or its
 * drainage role), with the IFC 4.3 entity and `PredefinedType` for that.
 *
 * The importer brings each one back as the class it was exported from, so
 * our own export still lands every part with the class it had.
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, PART_TYPE_POINT, activeClassRegistry, asElementId, asRevision, buildClassIndex, gatedRecordFeatures, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { runScript, sliceModel, type ScriptDefinition } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { derivedIfcGuid, exportIfc, ifcEntityName, importIfc, isUuid, ownAttributes, predefinedTypes, primaryClass, projectNamespace, readStep, uuidToIfcGuid, type ReadEntity, type StepFile } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import kitchen from "../../bim-script/examples/commercial-kitchen-dwv-grease";
import recirc from "../../bim-script/examples/domestic-water-recirc-pressure-loss";
import fuelGas from "../../bim-script/examples/fuel-gas-hybrid-pressure";
import riser from "../../bim-script/examples/plumbing-riser";
import { PROJECT_ID, TIME_STAMP, syntheticModel } from "./c5i-model";

const PROJECT = { id: PROJECT_ID, name: "Synthetic part classes" };

/** What each first-party plumbing part is written as: entity and PredefinedType. */
const EXPECTED: Readonly<Record<string, readonly [string, string]>> = {
  "builtin:plumbing-wc-flush-tank@1": ["IfcSanitaryTerminal", "TOILETPAN"],
  "builtin:plumbing-wc-flushometer@1": ["IfcSanitaryTerminal", "TOILETPAN"],
  "builtin:plumbing-urinal@1": ["IfcSanitaryTerminal", "URINAL"],
  "builtin:plumbing-lavatory@1": ["IfcSanitaryTerminal", "WASHHANDBASIN"],
  "builtin:plumbing-hand-sink@1": ["IfcSanitaryTerminal", "WASHHANDBASIN"],
  "builtin:plumbing-sink-1@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-sink-2@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-sink-3@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-mop-sink@1": ["IfcSanitaryTerminal", "SINK"],
  "builtin:plumbing-floor-drain@1": ["IfcWasteTerminal", "FLOORTRAP"],
  "builtin:plumbing-floor-sink@1": ["IfcWasteTerminal", "FLOORWASTE"],
  "builtin:plumbing-trench-drain@1": ["IfcWasteTerminal", "FLOORWASTE"],
  "builtin:plumbing-hose-bibb@1": ["IfcSanitaryTerminal", "USERDEFINED"],
  "builtin:plumbing-drinking-fountain@1": ["IfcSanitaryTerminal", "SANITARYFOUNTAIN"],
  "builtin:plumbing-ice-maker@1": ["IfcElectricAppliance", "USERDEFINED"],
  "builtin:plumbing-dishwasher@1": ["IfcElectricAppliance", "DISHWASHER"],
  "builtin:plumbing-water-heater-tank@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-heater-electric-tank@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-heater-gas-tankless@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-water-heater-electric-tankless@1": ["IfcBoiler", "WATER"],
  "builtin:plumbing-gas-range@1": ["IfcBurner", "USERDEFINED"],
  "builtin:plumbing-gas-fryer@1": ["IfcBurner", "USERDEFINED"],
  "builtin:plumbing-gas-grill@1": ["IfcBurner", "USERDEFINED"],
  "builtin:water-closet-floor@1": ["IfcSanitaryTerminal", "USERDEFINED"],
  "builtin:lavatory-wall@1": ["IfcSanitaryTerminal", "USERDEFINED"],
  "builtin:plumbing-expansion-tank@1": ["IfcTank", "EXPANSION"],
  "builtin:plumbing-buffer-tank@1": ["IfcTank", "STORAGE"],
  "builtin:plumbing-water-meter@1": ["IfcFlowMeter", "WATERMETER"],
  "builtin:plumbing-gas-meter@1": ["IfcFlowMeter", "GASMETER"],
  "builtin:plumbing-recirc-pump@1": ["IfcPump", "CIRCULATOR"],
  "builtin:plumbing-booster-pump@1": ["IfcPump", "USERDEFINED"],
  "builtin:plumbing-sump-pump@1": ["IfcPump", "SUMPPUMP"],
  "builtin:plumbing-sewage-ejector@1": ["IfcPump", "SUBMERSIBLEPUMP"],
  "builtin:plumbing-grease-interceptor@1": ["IfcInterceptor", "GREASE"],
  "builtin:plumbing-roof-drain@1": ["IfcWasteTerminal", "ROOFDRAIN"],
  "builtin:plumbing-overflow-roof-drain@1": ["IfcWasteTerminal", "ROOFDRAIN"],
  "builtin:plumbing-vtr@1": ["IfcStackTerminal", "USERDEFINED"],
  "builtin:plumbing-water-softener@1": ["IfcFilter", "WATERFILTER"],
  "builtin:plumbing-condensate-neutralizer@1": ["IfcFilter", "USERDEFINED"],
  "builtin:plumbing-rpz@1": ["IfcValve", "DOUBLECHECK"],
  "builtin:plumbing-dcva@1": ["IfcValve", "DOUBLECHECK"],
  "builtin:plumbing-pvb@1": ["IfcValve", "ANTIVACUUM"],
  "builtin:plumbing-prv@1": ["IfcValve", "PRESSUREREDUCING"],
  "builtin:plumbing-gas-regulator@1": ["IfcValve", "PRESSUREREDUCING"],
  "builtin:plumbing-mixing-valve@1": ["IfcValve", "MIXING"],
  "builtin:plumbing-backwater-valve@1": ["IfcValve", "CHECK"],
  "builtin:plumbing-trap-primer@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-cleanout-floor@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-cleanout-wall@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-cleanout-inline@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-cleanout@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-sediment-trap@1": ["IfcValve", "USERDEFINED"],
  "builtin:plumbing-sanitary-manhole-existing@1": ["IfcValve", "USERDEFINED"],
};

const PLUMBING_CATEGORIES = new Set(["pipe_accessory", "plumbing_fixture"]);

/** The GlobalId the export gives a record that wasn't imported. */
const guidOf = (id: string): string => (isUuid(id) ? uuidToIfcGuid(id) : derivedIfcGuid(projectNamespace(PROJECT_ID), `element:${id}`));

/** A product's entity (schema spelling), PredefinedType and ObjectType. */
function written(file: StepFile, guid: string): { entity: string; predefinedType: string | null; objectType: string | null } {
  const e: ReadEntity | undefined = [...file.entities.values()].find((x) => x.args[0]?.kind === "string" && x.args[0].value === guid);
  if (!e) throw new Error(`no product with GlobalId ${guid}`);
  const entity = ifcEntityName(e.type) ?? e.type;
  const at = ownAttributes(entity).indexOf("PredefinedType");
  const pt = at >= 0 ? e.args[8 + at] : undefined;
  const ot = e.args[4];
  return { entity, predefinedType: pt?.kind === "enum" ? pt.value : null, objectType: ot?.kind === "string" ? ot.value : null };
}

describe("a part is written as what it is (#258 item 6)", () => {
  const library = activePackSet()
    .items(PART_TYPE_POINT)
    .filter((row) => PLUMBING_CATEGORIES.has(row.entry.definition.category));
  const base = { version: 1, authoredRev: {} };
  const records: BimElement[] = library.flatMap((row, i) => [
    { ...base, id: asElementId(`pt-${i}`), kind: "part_type", definition: row.entry.definition },
    { ...base, id: asElementId(`part-${i}`), kind: "part", typeId: asElementId(`pt-${i}`), levelId: asElementId("lvl-1"), position: { x: 1000 * (i % 10), y: 1000 * Math.floor(i / 10) }, offsetMm: 0, rotationDeg: 0, mark: `P-${i}`, values: {} },
  ] as BimElement[]);
  const out = exportIfc({ model: syntheticModel(records), project: PROJECT, timeStamp: TIME_STAMP });
  const file = readStep(out.text);

  it("writes each first-party plumbing part with its own IFC 4.3 entity and PredefinedType", () => {
    const got: Record<string, readonly [string, string]> = {};
    library.forEach((row, i) => {
      const w = written(file, guidOf(`part-${i}`));
      got[row.entry.id] = [w.entity, w.predefinedType ?? "$"];
    });
    expect(got).toEqual(EXPECTED);
  });

  it("names a user-defined kind by the part's family, and its type object agrees", () => {
    library.forEach((row, i) => {
      const w = written(file, guidOf(`part-${i}`));
      expect(predefinedTypes(w.entity).has(w.predefinedType ?? "")).toBe(true);
      if (w.predefinedType === "USERDEFINED") expect(w.objectType).toBe(row.entry.definition.familyName);
    });
    // Each type object is the entity's own type entity, with the same PredefinedType.
    const types = [...file.entities.values()].filter((e) => /^IFC(VALVE|SANITARYTERMINAL|WASTETERMINAL|BOILER|BURNER|ELECTRICAPPLIANCE|TANK|FLOWMETER|PUMP|INTERCEPTOR|STACKTERMINAL|FILTER)TYPE$/.test(e.type));
    expect(new Set(types.map((t) => t.type))).toEqual(new Set(Object.values(EXPECTED).map(([entity]) => `${entity.toUpperCase()}TYPE`)));
    expect(out.report.warnings.filter((w) => /is not a .* type/.test(w))).toEqual([]);
  });

  it("falls back to USERDEFINED for unrecognized prototype-key values without dropping the part", () => {
    const sampleAccessory = library.find((row) => row.entry.definition.category === "pipe_accessory");
    const sampleFixture = library.find((row) => row.entry.definition.category === "plumbing_fixture");
    if (!sampleAccessory || !sampleFixture) throw new Error("expected sample plumbing part types");
    const cases: Array<{ id: string; baseDef: typeof sampleAccessory.entry.definition; familyName: string; typeValues: Record<string, string>; expectedEntity: string }> = [
      { id: "proto-conn-ctor", baseDef: sampleAccessory.entry.definition, familyName: "Firm Valve Constructor", typeValues: { default_connection_type: "constructor" }, expectedEntity: "IfcValve" },
      { id: "proto-conn-dunder", baseDef: sampleAccessory.entry.definition, familyName: "Firm Valve Proto", typeValues: { default_connection_type: "__proto__" }, expectedEntity: "IfcValve" },
      { id: "proto-role-ctor", baseDef: sampleAccessory.entry.definition, familyName: "Firm Drainage Constructor", typeValues: { drainage_role: "constructor" }, expectedEntity: "IfcValve" },
      { id: "proto-role-tostring", baseDef: sampleAccessory.entry.definition, familyName: "Firm Drainage ToString", typeValues: { drainage_role: "toString" }, expectedEntity: "IfcValve" },
      { id: "proto-fixture-ctor", baseDef: sampleFixture.entry.definition, familyName: "Firm Fixture Constructor", typeValues: { default_connection_type: "constructor" }, expectedEntity: "IfcSanitaryTerminal" },
      { id: "proto-fixture-dunder", baseDef: sampleFixture.entry.definition, familyName: "Firm Fixture Proto", typeValues: { default_connection_type: "__proto__" }, expectedEntity: "IfcSanitaryTerminal" },
    ];
    const protoRecords: BimElement[] = cases.flatMap((c, i) => [
      {
        ...base,
        id: asElementId(`pt-${c.id}`),
        kind: "part_type",
        definition: { ...c.baseDef, familyName: c.familyName, typeValues: c.typeValues },
      },
      {
        ...base,
        id: asElementId(c.id),
        kind: "part",
        typeId: asElementId(`pt-${c.id}`),
        levelId: asElementId("lvl-1"),
        position: { x: 1000 * i, y: 0 },
        offsetMm: 0,
        rotationDeg: 0,
        mark: `F-${i}`,
        values: {},
      },
    ] as BimElement[]);
    const protoOut = exportIfc({ model: syntheticModel(protoRecords), project: PROJECT, timeStamp: TIME_STAMP });
    const protoFile = readStep(protoOut.text);
    expect(protoOut.report.warnings.filter((w) => w.includes("left out of the file"))).toEqual([]);
    for (const c of cases) {
      expect(written(protoFile, guidOf(c.id))).toEqual({
        entity: c.expectedEntity,
        predefinedType: "USERDEFINED",
        objectType: c.familyName,
      });
    }
  });
});

describe("a sprinkler head is a fire suppression terminal (idea 59)", () => {
  // 213 heads in a real model were pipe accessories and exported as IfcValve. A pipe accessory whose type says how
  // the head is mounted is a sprinkler head; one that doesn't stays a valve.
  const accessory = activePackSet()
    .items(PART_TYPE_POINT)
    .find((row) => row.entry.id === "builtin:plumbing-trap-primer@1");
  if (!accessory) throw new Error("expected the first-party trap primer");
  const base = { version: 1, authoredRev: {} };
  const head = { ...accessory.entry.definition, familyName: "Sprinkler head, synthetic", typeValues: { ...accessory.entry.definition.typeValues, sprinkler_orientation: "Pendent" } };
  const records = [
    { ...base, id: asElementId("pt-head"), kind: "part_type", definition: head },
    { ...base, id: asElementId("pt-valve"), kind: "part_type", definition: accessory.entry.definition },
    { ...base, id: asElementId("head-1"), kind: "part", typeId: asElementId("pt-head"), levelId: asElementId("lvl-1"), position: { x: 0, y: 0 }, offsetMm: 2700, rotationDeg: 0, mark: "SH-1", values: {} },
    { ...base, id: asElementId("valve-1"), kind: "part", typeId: asElementId("pt-valve"), levelId: asElementId("lvl-1"), position: { x: 2000, y: 0 }, offsetMm: 0, rotationDeg: 0, mark: "V-1", values: {} },
  ] as BimElement[];
  const model = syntheticModel(records);
  const out = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP });
  const file = readStep(out.text);

  it("writes the head as IfcFireSuppressionTerminal .SPRINKLER. with its own type object, and the plain accessory as a valve", () => {
    expect(written(file, guidOf("head-1"))).toEqual({ entity: "IfcFireSuppressionTerminal", predefinedType: "SPRINKLER", objectType: null });
    expect(written(file, guidOf("valve-1")).entity).toBe("IfcValve");
    const types = [...file.entities.values()].filter((e) => e.type === "IFCFIRESUPPRESSIONTERMINALTYPE");
    expect(types).toHaveLength(1);
    expect(out.report.warnings.filter((w) => /is not a .* type/.test(w))).toEqual([]);
  });

  it("is read back as a fire suppression terminal, as any file's heads are (the reader is unchanged)", () => {
    const plan = importIfc(out.text, { model: { modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, referenceId: "ref", sourceKey: "sh", sourceId: "sh", label: "Heads", disciplines: ["plumbing"] });
    expect(plan.records.some((r) => r.kind === "part" && r.provenance?.ifcGlobalId === guidOf("valve-1"))).toBe(true);
    expect(plan.records.some((r) => r.kind === "part" && r.provenance?.ifcGlobalId === guidOf("head-1"))).toBe(false);
  });
});

describe("our own export brings every part back as the class it had", () => {
  const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
  const SOURCE = { referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Round trip", disciplines: ["architecture", "mechanical", "electrical", "plumbing", "civil"] };

  async function built(def: ScriptDefinition): Promise<ModelState> {
    const m = new Log({ modelId: "examples", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
    const out = await runScript(def, { slice: sliceModel(m.head, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:part-ifc-classes" });
    if (out.kind !== "edits") throw new Error(`expected edits, got ${out.kind}`);
    for (const batch of out.batches) m.ok(batch);
    return m.head;
  }

  const classOf = (model: ModelState) => {
    const registry = activeClassRegistry();
    const index = buildClassIndex(registry, model);
    return (el: BimElement): string | null => primaryClass(registry, index, el)?.id ?? null;
  };

  /**
   * Pipe accessory and plumbing fixture GlobalId -> class id, before export and after import; and the entities they were
   * written as. Sprinkler heads (idea 59) are listed in `heads` instead: the reader leaves a file's heads as the linked model.
   */
  function roundTrip(model: ModelState): { before: Record<string, string | null>; after: Record<string, string | null>; entities: Set<string>; heads: string[] } {
    const out = exportIfc({ model, project: PROJECT, timeStamp: TIME_STAMP });
    const file = readStep(out.text);
    const before: Record<string, string | null> = {};
    const entities = new Set<string>();
    const heads: string[] = [];
    const was = classOf(model);
    for (const el of Object.values(model.elements)) {
      if (el.kind !== "part" || el.planned) continue;
      const type = model.elements[el.typeId];
      if (type?.kind !== "part_type" || !PLUMBING_CATEGORIES.has(type.definition.category)) continue;
      // A part of a class of its own (the civil add-on's inlets and manholes) is written as that class says; not this change.
      const cls = was(el);
      if (cls !== "mep.pipe_accessory" && cls !== "mep.plumbing_fixture") continue;
      const guid = el.provenance?.ifcGlobalId ?? guidOf(el.id);
      const entity = written(file, guid).entity;
      entities.add(entity);
      if (entity === "IfcFireSuppressionTerminal") {
        heads.push(el.mark ?? el.id);
        continue;
      }
      before[guid] = cls;
    }
    const plan = importIfc(out.text, { model: { modelId: "readback", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, ...SOURCE });
    const imported: ModelState = { modelId: "readback", revision: asRevision(1), elements: Object.fromEntries(plan.records.map((r) => [r.id, r])), connections: [], settings: DEFAULT_SETTINGS };
    const is = classOf(imported);
    const after: Record<string, string | null> = {};
    for (const el of plan.records) if (el.kind === "part" && el.provenance?.ifcGlobalId && el.provenance.ifcGlobalId in before) after[el.provenance.ifcGlobalId] = is(el);
    return { before, after, entities, heads };
  }

  it("the showcase", () => {
    const { before, after, entities, heads } = roundTrip(createShowcaseDemoModel("showcase-part-classes"));
    expect(Object.keys(before).length).toBeGreaterThan(15);
    expect(after).toEqual(before);
    // Conference 201's two pendent heads on P-001 are written as sprinklers, not valves (idea 59).
    expect(heads.sort()).toEqual(["SH-1", "SH-2"]);
    // The showcase's meters, pumps, tanks, drains and water heaters are no longer valves and sanitary terminals.
    for (const entity of ["IfcFlowMeter", "IfcPump", "IfcTank", "IfcWasteTerminal", "IfcBoiler", "IfcFireSuppressionTerminal"]) expect(entities).toContain(entity);
  });

  it.each([
    ["commercial-kitchen-dwv-grease", kitchen],
    ["domestic-water-recirc-pressure-loss", recirc],
    ["fuel-gas-hybrid-pressure", fuelGas],
    ["plumbing-riser", riser],
  ])("the %s example", async (_name, def) => {
    const { before, after } = roundTrip(await built(def));
    expect(Object.keys(before).length).toBeGreaterThan(0);
    expect(after).toEqual(before);
  });
});
