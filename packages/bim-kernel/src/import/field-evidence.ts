import type { FieldDef } from "../registry/types";
import type { BimElement, ModelState } from "../types";
import { rectangleAxis, verticalPrism } from "./shape";
import type { ImportFieldCheck, ImportFieldProbe, ImportFieldValue, ImportProduct } from "./types";
import { evidenceText } from "./object-evidence";

/** Comparisons are opt-in and limited to fields with a corresponding source read and a known native field. */
export function wallFieldProbes(product: ImportProduct, fields: readonly FieldDef[]): ImportFieldProbe[] {
  const out: ImportFieldProbe[] = [];
  const [solid] = product.geometry.extrusions;
  const prism = solid?.rectangle && !solid.outerBound ? verticalPrism(product.geometry) : null;
  const thickness = prism ? rectangleAxis(prism.outline)?.thickness : undefined;
  if (thickness !== undefined && Number.isFinite(thickness)) {
    out.push({ kind: "wall-thickness", label: "Wall thickness", sourceField: "Short side of the IFC wall's rectangular profile in plan", sourceValue: lengthValue(thickness) });
  }
  for (const field of fields) {
    if (out.length >= 5) break;
    if (field.binding !== "instance" || field.valueType !== "boolean" || !field.key || !field.ifc || !("pset" in field.ifc)) continue;
    const { pset, property } = field.ifc;
    const group = product.properties[pset];
    if (!group || !Object.hasOwn(group, property)) continue;
    const value = group[property];
    out.push({
      kind: "flag",
      key: field.key,
      label: evidenceText(field.label, 120),
      sourceField: evidenceText(`${pset}.${property}`, 160),
      sourceValue: typeof value === "boolean" ? { kind: "boolean", value } : null,
    });
  }
  return out;
}

/** A narrow plan-geometry and relationship comparison, not IFC placement or full body fidelity. */
export function openingFieldProbes(product: ImportProduct): ImportFieldProbe[] {
  const [solid] = product.geometry.extrusions;
  const bounds = product.measuredOpeningPlacement && solid?.rectangle && !solid.outerBound && verticalPrism(product.geometry) ? product.geometry.bounds : null;
  return [
    { kind: "opening-host", label: "Host wall", sourceField: "Wall GlobalId from one IFC fill and void relationship", sourceValue: globalIdValue(product.verifiedOpeningHostId) },
    ...(["x", "y"] as const).map((axis) => ({
      kind: "opening-centre" as const,
      axis,
      label: `Plan centre ${axis.toUpperCase()}`,
      sourceField: "Centre of the decoded IFC rectangular body bounds in proposal coordinates",
      sourceValue: bounds ? finiteLengthValue((bounds.min[axis] + bounds.max[axis]) / 2) : null,
    })),
  ];
}

/** Compare to the actual landed record. Missing or later-deleted records produce no conclusion. */
export function checkImportFields(probes: readonly ImportFieldProbe[], landed: BimElement | undefined, elements?: ModelState["elements"]): ImportFieldCheck[] | undefined {
  if (!landed || (landed.kind !== "wall" && landed.kind !== "opening")) return undefined;
  const verified = probes.flatMap((probe): ImportFieldCheck[] => {
    const { label, sourceField, sourceValue } = probe;
    let branchValue: ImportFieldValue | null;
    if (landed.kind === "wall") {
      if (probe.kind === "wall-thickness") branchValue = finiteLengthValue(landed.thickness);
      else if (probe.kind === "flag") {
        const values = landed.values;
        const read = values && Object.hasOwn(values, probe.key) ? values[probe.key] : undefined;
        branchValue = typeof read === "boolean" ? { kind: "boolean", value: read } : null;
      } else return [];
    } else if (probe.kind === "opening-centre") {
      branchValue = finiteLengthValue(landed.position[probe.axis]);
    } else if (probe.kind === "opening-host") {
      const host = elements?.[landed.hostId];
      branchValue = host?.kind === "wall" && landed.provenance?.source && host.provenance?.source === landed.provenance.source
        ? globalIdValue(host.provenance.ifcGlobalId)
        : null;
    } else return [];
    const outcome = sourceValue === null ? "unread"
      : branchValue === null ? "not-carried"
      : sourceValue.kind === branchValue.kind && sourceValue.value === branchValue.value ? "preserved" : "changed";
    return [{ label, sourceField, sourceValue, branchValue, outcome }];
  });
  return verified.length > 0 ? verified : undefined;
}

/** Ignore floating-point noise below one millionth of a millimetre. */
function lengthValue(value: number): ImportFieldValue {
  return { kind: "length", unit: "mm", value: Number(value.toFixed(6)) };
}

function finiteLengthValue(value: number): ImportFieldValue | null {
  return Number.isFinite(value) ? lengthValue(value) : null;
}

function globalIdValue(value: string | undefined): ImportFieldValue | null {
  return value && /^[0-3][0-9A-Za-z_$]{21}$/.test(value) ? { kind: "global-id", value } : null;
}
