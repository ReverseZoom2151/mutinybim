/**
 * What an IFC 4.3 construct the writer can emit becomes in an IFC4 file
 * (`exportIfc({ schema: "IFC4" })`). IFC4 here is IFC4 ADD2 TC1, the
 * buildingSMART release (`FILE_SCHEMA(('IFC4'))`) that IfcOpenShell's and
 * web-ifc's IFC4 schemas follow.
 *
 * Element and element type entities IFC4 has no counterpart for are written as
 * the nearest IFC4 entity below, USERDEFINED, with what they were in
 * ObjectType; a PredefinedType member IFC4's enumeration lacks becomes
 * USERDEFINED with the member in ObjectType (ElementType on a type). Every
 * such change is named in the export report. Nothing is written that IFC4
 * does not define.
 */

/** The IFC4 entity an IFC 4.3 element entity is written as, and its member when one fits exactly. */
export interface Ifc4Equivalent {
  /** An instantiable IFC4 element entity. */
  readonly entity: string;
  /** A member of that entity's IFC4 PredefinedType enumeration; absent: USERDEFINED. */
  readonly predefinedType?: string;
}

const PROXY4: Ifc4Equivalent = { entity: "IfcBuildingElementProxy" };
/** IfcGeographicElement (IFC4 5.4.3.x, "geographic feature"): ground and soil, which IFC4 has no geotechnical entity for. */
const GROUND: Ifc4Equivalent = { entity: "IfcGeographicElement" };

/**
 * IFC 4.3 element occurrence entities that IFC4 ADD2 TC1 does not have (their
 * type entities follow the occurrence: the IFC4 entity's own type, when it has
 * one). The left side is every one of them; IfcBuildingElementProxy is the
 * IFC4 entity for "an element not defined by the entities of the schema".
 */
export const IFC4_EQUIVALENT: Readonly<Record<string, Ifc4Equivalent>> = {
  // IfcBuiltElement replaced IfcBuildingElement, which is ABSTRACT in IFC4.
  IfcBuiltElement: PROXY4,
  // Electrical: IFC4 has IfcElectricDistributionBoard with the same building members.
  IfcDistributionBoard: { entity: "IfcElectricDistributionBoard" },
  IfcElectricFlowTreatmentDevice: { entity: "IfcFlowTreatmentDevice" },
  IfcMobileTelecommunicationsAppliance: { entity: "IfcCommunicationsAppliance" },
  // Distribution elements: their IFC4 supertype, which IFC4 lets you instantiate.
  IfcConveyorSegment: { entity: "IfcFlowSegment" },
  IfcLiquidTerminal: { entity: "IfcFlowTerminal" },
  IfcSignal: { entity: "IfcFlowTerminal" },
  // Foundations: IfcFootingTypeEnum has CAISSON_FOUNDATION in IFC4.
  IfcCaissonFoundation: { entity: "IfcFooting", predefinedType: "CAISSON_FOUNDATION" },
  IfcDeepFoundation: PROXY4,
  // Geotechnics and earthworks (new in 4.3).
  IfcBorehole: GROUND,
  IfcGeomodel: GROUND,
  IfcGeoslice: GROUND,
  IfcGeotechnicalAssembly: GROUND,
  IfcGeotechnicalElement: GROUND,
  IfcGeotechnicalStratum: GROUND,
  IfcEarthworksCut: PROXY4,
  IfcEarthworksElement: PROXY4,
  IfcEarthworksFill: PROXY4,
  IfcReinforcedSoil: PROXY4,
  // Infrastructure elements (new in 4.3).
  IfcBearing: PROXY4,
  IfcCourse: PROXY4,
  IfcImpactProtectionDevice: PROXY4,
  IfcKerb: PROXY4,
  IfcMooringDevice: PROXY4,
  IfcNavigationElement: PROXY4,
  IfcPavement: PROXY4,
  IfcRail: PROXY4,
  IfcSign: PROXY4,
  IfcTendonConduit: PROXY4,
  IfcTrackElement: PROXY4,
  IfcTransportationDevice: PROXY4,
  IfcVehicle: PROXY4,
  IfcVibrationDamper: PROXY4,
};

/**
 * Every entity the writer can emit under IFC 4.3 that IFC4 ADD2 TC1 does not
 * define: the element entities above and their types, IfcBuiltSystem (IFC4:
 * IfcBuildingSystem) and IfcQuantityNumber (IFC4: IfcQuantityCount, whose
 * IfcCountMeasure is a NUMBER). An IFC4 file holds none of them.
 */
export const IFC4X3_ONLY_ENTITIES: readonly string[] = [
  ...Object.keys(IFC4_EQUIVALENT),
  ...Object.keys(IFC4_EQUIVALENT).filter((e) => !["IfcBorehole", "IfcEarthworksCut", "IfcEarthworksElement", "IfcEarthworksFill", "IfcGeomodel", "IfcGeoslice", "IfcGeotechnicalAssembly", "IfcGeotechnicalElement", "IfcGeotechnicalStratum", "IfcReinforcedSoil"].includes(e)).map((e) => `${e}Type`),
  "IfcBuiltSystem",
  "IfcQuantityNumber",
].sort();

/** IfcAnalysisModelTypeEnum, the same in both schemas. */
export const ANALYSIS_MODEL_TYPES: ReadonlySet<string> = new Set(["IN_PLANE_LOADING_2D", "OUT_PLANE_LOADING_2D", "LOADING_3D", "USERDEFINED", "NOTDEFINED"]);
