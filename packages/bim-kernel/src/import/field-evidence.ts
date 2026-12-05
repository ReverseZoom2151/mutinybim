import { hostVoidRow } from "../hosting/contract";
import { hostLineOf } from "../hosting/rows";
import { elementClass } from "../categories/element";
import { wallBaseAtMm } from "../placement/surface-bind";
import { withModelStatePacks } from "../packs/scope";
import { activeClassRegistry } from "../registry";
import type { FieldDef } from "../registry/types";
import { elementLevel } from "../surfaces/faces";
import type { BimElement, ModelState, Opening } from "../types";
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

/** A narrow body-geometry and relationship comparison, not IFC placement or full body fidelity. */
export function openingFieldProbes(product: ImportProduct): ImportFieldProbe[] {
  const [solid] = product.geometry.extrusions;
  const prism = product.measuredOpeningPlacement && solid?.rectangle && !solid.outerBound ? verticalPrism(product.geometry) : null;
  const bounds = prism ? product.geometry.bounds : null;
  // The conversion prism accepts slightly tilted bodies. This independent reading does not.
  const upright = prism && solid && product.measuredOpeningBody && Math.hypot(solid.along.x, solid.along.y) <= 1e-6
    && solid.base.every((point) => Math.abs(point.z - (solid.base[0]?.z ?? NaN)) <= 1e-6) ? prism : null;
  const sourceWidth = product.overall.width;
  const box = solid?.rectangle;
  let axis: ImportFieldValue | null = null;
  if (upright && box && sourceWidth !== null && Number.isFinite(sourceWidth) && sourceWidth > 0) {
    const onX = Math.abs(box.x - sourceWidth) <= 1e-6;
    const onY = Math.abs(box.y - sourceWidth) <= 1e-6;
    // The width can be either edge, and a square profile doesn't identify one.
    const [a, b, c] = upright.outline;
    if (onX !== onY && a && b && c) axis = onX ? axisAngle(b.x - a.x, b.y - a.y) : axisAngle(c.x - b.x, c.y - b.y);
  }
  return [
    { kind: "opening-host", label: "Host wall", sourceField: "Wall GlobalId from one IFC fill and void relationship", sourceValue: globalIdValue(product.verifiedOpeningHostId) },
    ...(["x", "y"] as const).map((axis) => ({
      kind: "opening-centre" as const,
      axis,
      label: `Plan centre ${axis.toUpperCase()}`,
      sourceField: "Centre of the decoded IFC rectangular body bounds in proposal coordinates",
      sourceValue: bounds ? finiteLengthValue((bounds.min[axis] + bounds.max[axis]) / 2) : null,
    })),
    { kind: "opening-bottom", label: "Bottom elevation", sourceField: "Bottom of the upright IFC rectangular body in proposal coordinates", sourceValue: upright ? finiteLengthValue(upright.bottom) : null },
    { kind: "opening-width-axis", label: "Width axis in plan", sourceField: "Rectangle edge matching IFC OverallWidth, in degrees from +X, modulo 180", sourceValue: axis },
  ];
}

type ProductFieldProbe = Extract<ImportFieldProbe, { kind: "product-class" | "product-storey" | "product-flag" | "slab-bottom" | "slab-depth" | "distribution-system" }>;
export const isProductFieldProbe = (probe: ImportFieldProbe): probe is ProductFieldProbe =>
  probe.kind === "product-class" || probe.kind === "product-storey" || probe.kind === "product-flag" || probe.kind === "slab-bottom" || probe.kind === "slab-depth" || probe.kind === "distribution-system";

/** Probe explicit source fields independently of the import rule's placement and class choices. */
export function productFieldProbes(product: ImportProduct, kind: string, fields: readonly FieldDef[], referenceId: string, sourceVersion: string): ProductFieldProbe[] {
  const out: ProductFieldProbe[] = [
    { kind: "product-class", label: "IFC class mapping", sourceField: "Entity named by the source object. Compared to the landed class's registered IFC mapping, not a second export.", sourceValue: ifcEntityValue(product.entity) },
    { kind: "product-storey", label: "Building storey", sourceField: "Storey GlobalId from one direct IFC containment relationship",
      sourceValue: globalIdValue(product.verifiedStoreyId), referenceId },
  ];
  if (kind === "run_segment" || kind === "run_fitting") out.push({
    kind: "distribution-system", label: "Distribution system", sourceField: "System GlobalId from one direct IFC group membership",
    sourceValue: globalIdValue(product.verifiedDistributionSystemId), sourceVersion,
  });
  if (kind === "slab") {
    const [extrusion] = product.geometry.extrusions;
    const prism = product.measuredSlabBody && extrusion && !extrusion.circle && !extrusion.outerBound && (product.openings ?? 0) === 0 &&
      Math.hypot(extrusion.along.x, extrusion.along.y) <= 1e-6 && extrusion.base.every((p) => Math.abs(p.z - (extrusion.base[0]?.z ?? NaN)) <= 1e-6)
      ? verticalPrism(product.geometry) : null;
    out.push(
      { kind: "slab-bottom", label: "Slab bottom elevation", sourceField: "Bottom of one directly read slab prism in the proposal frame", sourceValue: prism ? finiteLengthValue(prism.bottom) : null },
      { kind: "slab-depth", label: "Slab thickness", sourceField: "Depth of one directly read upright slab prism", sourceValue: prism ? finiteLengthValue(prism.top - prism.bottom) : null },
    );
  }
  if (kind !== "wall") for (const field of fields) {
    if (out.filter((p) => p.kind === "product-flag").length >= 2) break;
    if (field.binding !== "instance" || field.valueType !== "boolean" || !field.key || !field.ifc || !("pset" in field.ifc)) continue;
    const { pset, property } = field.ifc;
    const group = product.properties[pset];
    if (!group || !Object.hasOwn(group, property)) continue;
    const value = group[property];
    out.push({ kind: "product-flag", key: field.key, label: evidenceText(field.label, 120), sourceField: evidenceText(`${pset}.${property}`, 160),
      sourceValue: typeof value === "boolean" ? { kind: "boolean", value } : null });
  }
  return out;
}

export function checkImportProductFields(probes: readonly ProductFieldProbe[], landed: BimElement | undefined, model: ModelState): ImportFieldCheck[] | undefined {
  if (!landed || !probes.length) return undefined;
  return withModelStatePacks(model, () => probes.map((probe) => {
    const { label, sourceField, sourceValue } = probe;
    let branchValue: ImportFieldValue | null = null;
    if (probe.kind === "product-class") {
      const classId = elementClass(model.elements, landed);
      branchValue = ifcEntityValue(classId ? activeClassRegistry().getClass(classId)?.ifc?.entity : undefined);
    } else if (probe.kind === "product-storey") {
      const level = elementLevel(model.elements, landed);
      // Matching a level by name or height did not preserve the source identity by itself.
      const source = level?.source;
      branchValue = globalIdValue(level?.linkedStoreys?.[probe.referenceId] ?? (source?.referenceId === probe.referenceId ? source.storeyId : undefined));
    } else if (probe.kind === "slab-depth" && landed.kind === "slab") {
      branchValue = finiteLengthValue(landed.thickness);
    } else if (probe.kind === "distribution-system" && (landed.kind === "run_segment" || landed.kind === "run_fitting")) {
      const system = model.elements[landed.systemId];
      branchValue = landed.provenance?.source === probe.sourceVersion && system?.kind === "mep_system" && system.provenance?.source === probe.sourceVersion
        ? globalIdValue(system.provenance.ifcGlobalId) : null;
    } else if (probe.kind === "slab-bottom" && landed.kind === "slab") {
      const level = elementLevel(model.elements, landed);
      branchValue = level ? finiteLengthValue(level.elevationMm - landed.thickness) : null;
    } else if (probe.kind === "product-flag" && "values" in landed) {
      const values = landed.values;
      const value: unknown = values && Object.getOwnPropertyDescriptor(values, probe.key)?.value;
      branchValue = typeof value === "boolean" ? { kind: "boolean", value } : null;
    }
    return { label, sourceField, sourceValue, branchValue, outcome: outcomeOf(sourceValue, branchValue) };
  }));
}

function ifcEntityValue(value: string | undefined): ImportFieldValue | null {
  return value && /^Ifc[A-Za-z0-9]+$/i.test(value) && value.length <= 96 ? { kind: "ifc-entity", value } : null;
}

function outcomeOf(source: ImportFieldValue | null, branch: ImportFieldValue | null): ImportFieldCheck["outcome"] {
  return source === null ? "unread" : branch === null ? "not-carried"
    : source.kind === branch.kind && source.value === branch.value ? "preserved" : "changed";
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
    } else if (probe.kind === "opening-bottom" || probe.kind === "opening-width-axis") {
      branchValue = elements ? nativeOpeningGeometry(landed, elements, probe.kind) : null;
    } else if (probe.kind === "opening-host") {
      const host = elements?.[landed.hostId];
      branchValue = host?.kind === "wall" && landed.provenance?.source && host.provenance?.source === landed.provenance.source
        ? globalIdValue(host.provenance.ifcGlobalId)
        : null;
    } else return [];
    const outcome = outcomeOf(sourceValue, branchValue);
    return [{ label, sourceField, sourceValue, branchValue, outcome }];
  });
  return verified.length > 0 ? verified : undefined;
}

function axisAngle(dx: number, dy: number): ImportFieldValue | null {
  if (!(Number.isFinite(dx) && Number.isFinite(dy)) || (dx === 0 && dy === 0)) return null;
  const angle = (((Math.atan2(dy, dx) * 180) / Math.PI) + 360) % 180;
  return { kind: "angle", unit: "deg", value: Number(angle.toFixed(6)) % 180 };
}

function nativeOpeningGeometry(opening: Opening, elements: ModelState["elements"], kind: "opening-bottom" | "opening-width-axis"): ImportFieldValue | null {
  const host = elements[opening.hostId];
  if (host?.kind !== "wall") return null;
  if (kind === "opening-width-axis") {
    const line = hostLineOf(host, elements);
    return line ? axisAngle(line.end.x - line.start.x, line.end.y - line.start.y) : null;
  }
  const level = elementLevel(elements, opening);
  // Read only this opening's void from the native row, not every opening on the wall.
  const profile = hostVoidRow(opening.kind)?.voidOf(opening, host, elements)?.profile;
  if (!level || !profile?.length) return null;
  const sill = Math.min(...profile.map((p) => p.y));
  return finiteLengthValue(level.elevationMm + wallBaseAtMm(host, opening.offset) + sill);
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
