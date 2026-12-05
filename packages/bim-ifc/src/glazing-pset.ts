/** IFC 4.3's property for an explicitly authored, unitless solar heat gain coefficient. */
export const GLAZING_PSET = "Pset_DoorWindowGlazingType";
/** The home used by the registry and by older opening exports. Curtain walls keep their existing exchange path. */
export const LEGACY_GLAZING_PSET = "Pset_GlazingProperties";
export const SHGC_PROPERTY = "SolarHeatGainTransmittance";
export const OPTICAL_PROPERTIES: ReadonlySet<string> = new Set(["VisibleLightTransmittance", "VisibleLightReflectance"]);
export const SEASONAL_U_PROPERTIES: ReadonlySet<string> = new Set(["ThermalTransmittanceSummer", "ThermalTransmittanceWinter"]);

export function opticalFraction(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value + 0 : null;
}
/** The registry's historic IFC home for an overall envelope U-value. */
export const ENVELOPE_THERMAL_PSET = "Pset_WallCommon";
export const THERMAL_TRANSMITTANCE = "ThermalTransmittance";
export const THERMAL_UNIT_TYPE = "THERMALTRANSMITTANCEUNIT";

/** An overall opening U-value includes its frame. It is not a seasonal, glazing-only U-value. */
export function openingThermalPset(entity: string | undefined): string | undefined {
  if (entity === "IfcWindow" || entity === "IfcWindowType") return "Pset_WindowCommon";
  if (entity === "IfcDoor" || entity === "IfcDoorType") return "Pset_DoorCommon";
  return undefined;
}

export function glazingEntity(entity: string | undefined): boolean {
  return entity === "IfcWindow" || entity === "IfcDoor" || entity === "IfcWindowType" || entity === "IfcDoorType";
}

/** The model stores a decimal fraction, sometimes as text. Never interpret a percent, expression, or blank as a number. */
export function shgcFraction(value: unknown): number | null {
  const parsed = typeof value === "number" ? value
    : typeof value === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()) ? Number(value)
    : NaN;
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 1 ? parsed : null;
}
