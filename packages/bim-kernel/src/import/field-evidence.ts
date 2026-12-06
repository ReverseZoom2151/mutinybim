import type { FieldDef } from "../registry/types";
import type { BimElement, Slab } from "../types";
import { rectangleAxis, verticalPrism } from "./shape";
import type { ImportFieldCheck, ImportFieldProbe, ImportFieldValue, ImportProduct } from "./types";
import { evidenceText } from "./object-evidence";

/** Comparisons are opt-in and limited to fields with a corresponding source read and a known native field. */
export function wallFieldProbes(product: ImportProduct, fields: readonly FieldDef[], explicitMetricLength = false): ImportFieldProbe[] {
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
  if (explicitMetricLength && prism && thickness !== undefined && Number.isFinite(prism.bottom) && !product.openings) {
    out.push({ kind: "wall-base-elevation", sourceElevation: lengthValue(prism.bottom) });
  }
  return out;
}

/**
 * A repair candidate must be a true horizontal uncut extrusion whose outline
 * and depth already agree with the original conversion. Never repair XY, holes
 * or thickness based on this vertical measurement.
 */
export function slabFieldProbes(product: ImportProduct, slab: Slab): ImportFieldProbe[] {
  const prism = verticalPrism(product.geometry);
  const [solid] = product.geometry.extrusions;
  if (product.entity !== "IfcSlab" || !prism || !solid || product.openings ||
      solid.holes?.length || Math.hypot(solid.along.x, solid.along.y) > 1e-6 ||
      solid.base.some((p) => Math.abs(p.z - (solid.base[0]?.z ?? NaN)) > 1e-6) ||
      !Number.isFinite(prism.top) || Math.abs(prism.top - prism.bottom - slab.thickness) > 1e-6 ||
      prism.outline.length !== slab.outline.length || prism.outline.some((p, i) => {
        const q = slab.outline[i];
        return !q || Math.abs(p.x - q.x) > 1e-6 || Math.abs(p.y - q.y) > 1e-6;
      })) return [];
  return [{ kind: "slab-top-elevation", sourceElevation: lengthValue(prism.top) }];
}

/** Compare to the actual landed record. Missing or later-deleted records produce no conclusion. */
export function checkImportFields(probes: readonly ImportFieldProbe[], landed: BimElement | undefined): ImportFieldCheck[] | undefined {
  if (!landed || landed.kind !== "wall") return undefined;
  const values = landed.values;
  return probes.filter((probe) => probe.kind !== "wall-base-elevation" && probe.kind !== "slab-top-elevation").map((probe) => {
    const { label, sourceField, sourceValue } = probe;
    const read = probe.kind === "flag" && values && Object.hasOwn(values, probe.key) ? values[probe.key] : undefined;
    const branchValue: ImportFieldValue | null = probe.kind === "wall-thickness" && Number.isFinite(landed.thickness)
      ? lengthValue(landed.thickness)
      : typeof read === "boolean" ? { kind: "boolean", value: read } : null;
    const outcome = sourceValue === null ? "unread"
      : branchValue === null ? "not-carried"
      : sourceValue.value === branchValue.value ? "preserved" : "changed";
    return { label, sourceField, sourceValue, branchValue, outcome };
  });
}

/** Ignore floating-point noise below one millionth of a millimetre. */
function lengthValue(value: number): Extract<ImportFieldValue, { kind: "length" }> {
  return { kind: "length", unit: "mm", value: Number(value.toFixed(6)) };
}
