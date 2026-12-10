import { exportDxf, parseCadFile } from "@permitzip/bim-cad";
import { exportIfc, lengthScale, readIfcSource, readStep } from "@permitzip/bim-ifc";
import { payloadDigest, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";

/**
 * What a supported element keeps when it leaves MutinyBIM as IFC and as DXF,
 * read back from the written bytes and compared in one frame: model
 * millimetres from the internal origin (the IFC read with no host placement,
 * the DXF written in millimetres and not centred). Each aspect is reported on
 * its own with an explicit class. A format that has no way to say something
 * (a DXF has no object identity, no storey and no class) is `not_carried`,
 * never a pass. This is a witness for the selected elements, not a claim that
 * any exchange is lossless.
 */

export const PARITY_MAX_ELEMENTS = 20;

/** How one aspect fared in one format. */
export type ParityClass =
  /** Carried and read back unchanged. */
  | "preserved"
  /** Geometry read back inside the tolerance. */
  | "within_tolerance"
  /** Geometry read back, further off than the tolerance. */
  | "outside_tolerance"
  /** Carried in a smaller form (a CAD layer name instead of a class and properties). */
  | "reduced"
  /** The format has no place for it. */
  | "not_carried"
  /** Written but not readable back by MutinyBIM's own reader. */
  | "unreadable"
  /** The written file lost it: a different value, or no matching object. */
  | "lost"
  /** No native reference to compare with (the element has no 3D shape). */
  | "not_compared";

interface Box {
  readonly min: { readonly x: number; readonly y: number; readonly z: number };
  readonly max: { readonly x: number; readonly y: number; readonly z: number };
}

export interface ParityAspect {
  readonly class: ParityClass;
  readonly detail: string;
}

export interface ParityGeometry extends ParityAspect {
  /** Largest difference of the six box faces, mm. */
  readonly deviationMm?: number;
  readonly boundsMm?: Box;
}

export interface ElementParity {
  readonly id: string;
  readonly kind: string;
  readonly level: string | null;
  readonly native: { readonly boundsMm: Box };
  readonly ifc: {
    readonly globalId: string | null;
    readonly identity: ParityAspect;
    readonly geometry: ParityGeometry;
    readonly relationships: ParityAspect;
    readonly metadata: ParityAspect;
  };
  readonly dxf: {
    readonly identity: ParityAspect;
    readonly geometry: ParityGeometry;
    readonly relationships: ParityAspect;
    readonly metadata: ParityAspect;
  };
}

export interface InterchangeParityReport {
  readonly modelId: string;
  readonly revision: number;
  readonly toleranceMm: number;
  readonly frame: "model_mm_internal_origin";
  readonly ifc: { readonly sha256: string; readonly schema: string; readonly units: ParityAspect };
  readonly dxf: {
    readonly unit: string | null;
    readonly units: ParityAspect;
    /** Where a one-element DXF lands with the exporter's default options, for the first selected element. */
    readonly defaultFrame: ParityGeometry;
  };
  readonly elements: readonly ElementParity[];
  /** Per format, aspect and class: how many of the selected elements. */
  readonly summary: Readonly<Record<"ifc" | "dxf", Readonly<Record<string, Readonly<Partial<Record<ParityClass, number>>>>>>>;
}

export class ParityRefusal extends Error {}

const EXPORT_TIME = "2026-01-01T00:00:00Z";

function boxOf(points: Iterable<readonly [number, number, number]>): Box | null {
  let min = [Infinity, Infinity, Infinity];
  let max = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (const p of points) {
    any = true;
    min = min.map((v, i) => Math.min(v, p[i]!));
    max = max.map((v, i) => Math.max(v, p[i]!));
  }
  return any ? { min: { x: min[0]!, y: min[1]!, z: min[2]! }, max: { x: max[0]!, y: max[1]!, z: max[2]! } } : null;
}

function* meshPoints(model: ModelState, id: string): Generator<readonly [number, number, number]> {
  const scene = extractExportScene(model, { kind: "elements", ids: [id as ElementId] }, { detail: "medium", centerAtOrigin: false });
  for (const node of scene.nodes) {
    for (let i = 0; i + 2 < node.positions.length; i += 3) yield [node.positions[i]!, node.positions[i + 1]!, node.positions[i + 2]!];
  }
}

const round = (mm: number) => Math.round(mm * 1000) / 1000;
const roundBox = (box: Box): Box => ({
  min: { x: round(box.min.x), y: round(box.min.y), z: round(box.min.z) },
  max: { x: round(box.max.x), y: round(box.max.y), z: round(box.max.z) },
});

/** Compare a read-back box with the native one, face by face. Exported for its own test. */
export function compareBounds(native: Box | null, read: Box | null, toleranceMm: number, unreadable: string | null): ParityGeometry {
  if (!native) return { class: "not_compared", detail: "The element has no 3D shape to compare." };
  if (!read) return { class: "unreadable", detail: unreadable ?? "No shape could be read back." };
  const deviationMm = round(Math.max(
    Math.abs(read.min.x - native.min.x), Math.abs(read.min.y - native.min.y), Math.abs(read.min.z - native.min.z),
    Math.abs(read.max.x - native.max.x), Math.abs(read.max.y - native.max.y), Math.abs(read.max.z - native.max.z),
  ));
  const inside = deviationMm <= toleranceMm;
  return {
    class: inside ? "within_tolerance" : "outside_tolerance",
    detail: `Read-back box is ${deviationMm} mm from the native box at most${inside ? "" : `, more than ${toleranceMm} mm`}.`,
    deviationMm, boundsMm: roundBox(read),
  };
}

/** The element's level by name: its own level id when it has one, else the level its partition names. */
function levelName(model: ModelState, element: { readonly levelId?: unknown; readonly partition?: { readonly level: string } }): string | null {
  const level = typeof element.levelId === "string" ? model.elements[element.levelId] : undefined;
  if (level?.kind === "level") return level.name;
  return element.partition?.level ?? null;
}

/**
 * One element alone in a millimetre DXF, read back with MutinyBIM's own CAD
 * reader. `defaults` leaves centring to the exporter, which moves a
 * one-element export to the origin; off, it stays where the model puts it.
 */
function readDxf(model: ModelState, id: string, defaults: boolean) {
  const options = defaults ? { unit: "mm" as const, mode: "3d" as const } : { unit: "mm" as const, mode: "3d" as const, centerAtOrigin: false };
  const read = parseCadFile(exportDxf(model, { kind: "elements", ids: [id as ElementId] }, options, EXPORT_TIME).bytes, { format: "dxf" });
  const b = read.vectors.bounds;
  const hasShape = read.vectors.segments.length + (read.vectors.segments3d?.length ?? 0) > 0 && b.minZ !== undefined && b.maxZ !== undefined;
  const millimetres = read.cadUnit === "mm";
  return {
    unit: read.cadUnit ?? null,
    box: hasShape && millimetres ? { min: { x: b.minX, y: b.minY, z: b.minZ! }, max: { x: b.maxX, y: b.maxY, z: b.maxZ! } } : null,
    unreadable: hasShape ? "The DXF drawing unit isn't millimetres." : "No 3D linework was read back.",
    layers: read.vectors.layers.map((l) => l.name).filter((name) => name !== "0"),
  };
}

/** A DXF written with the exporter's default options keeps the model frame only when it isn't centred. */
function defaultFrame(model: ModelState, id: string, native: Box, toleranceMm: number): ParityGeometry {
  const read = readDxf(model, id, true);
  const compared = compareBounds(native, read.box, toleranceMm, read.unreadable);
  return compared.class === "outside_tolerance"
    ? { ...compared, class: "lost", detail: `With default options a one-element DXF of ${id} is moved to the origin: ${compared.detail} Use centerAtOrigin: false to keep model coordinates.` }
    : compared;
}

/** The element it is hosted in (a door's wall), when it has one. */
function hostOf(element: object): string | null {
  const host = (element as { readonly hostId?: unknown }).hostId;
  return typeof host === "string" ? host : null;
}

/** Storey containment, and the host a door or window fills an opening in: each must name the same thing in the IFC. */
function relationships(
  level: string | null, host: string | null,
  product: { readonly storeyId: string | null; readonly hostId: string | null },
  storeys: ReadonlyMap<string, string>, globalIds: Readonly<Record<string, string>>,
): ParityAspect {
  const lost: string[] = [];
  const kept: string[] = [];
  if (level !== null) {
    if (product.storeyId && storeys.get(product.storeyId) === level) kept.push(`contained in storey ${level}`);
    else lost.push(`not contained in a storey named ${level}`);
  }
  if (host !== null) {
    const hostGuid = Object.hasOwn(globalIds, host) ? globalIds[host] : undefined;
    if (hostGuid && product.hostId === hostGuid) kept.push(`fills an opening in ${host} (${hostGuid})`);
    else lost.push(`doesn't fill an opening in ${host}`);
  }
  if (lost.length === 0 && kept.length === 0) return { class: "not_compared", detail: "The element has no level or host." };
  const sentence = (parts: readonly string[]) => parts.join("; ");
  return lost.length > 0
    ? { class: "lost", detail: `In the IFC it ${sentence(lost)}${kept.length ? `; it is ${sentence(kept)}` : ""}.` }
    : { class: "preserved", detail: `In the IFC it is ${sentence(kept)}.` };
}

/** Compare the selected elements as written to IFC and to DXF against the native model. Nothing is saved or written to disk. */
export function interchangeParity(model: ModelState, ids: readonly string[], toleranceMm = 1): InterchangeParityReport {
  const selected = [...new Set(ids)];
  if (selected.length === 0 || selected.length > PARITY_MAX_ELEMENTS) throw new ParityRefusal(`Choose 1 to ${PARITY_MAX_ELEMENTS} elements.`);
  if (!Number.isFinite(toleranceMm) || toleranceMm <= 0) throw new ParityRefusal("Choose a positive tolerance in millimetres.");
  for (const id of selected) if (!model.elements[id]) throw new ParityRefusal(`There is no element ${id} in this model.`);
  const natives = new Map(selected.map((id) => [id, boxOf(meshPoints(model, id))]));
  const shapeless = selected.filter((id) => !natives.get(id));
  if (shapeless.length > 0) throw new ParityRefusal(`${shapeless.join(", ")}: no 3D shape. This report compares elements that have one.`);

  const ifcFile = exportIfc({ model, project: { id: model.modelId, name: model.modelId }, timeStamp: EXPORT_TIME });
  const step = readStep(ifcFile.text);
  const mmPerUnit = lengthScale(step);
  const source = readIfcSource(ifcFile.text, { sourceId: "parity", label: model.modelId, disciplines: [] });
  const products = new Map(source.products.map((p) => [p.sourceId, p]));
  const storeys = new Map(source.storeys.map((s) => [s.sourceId, s.name]));

  let dxfUnit: string | null = null;
  const elements = selected.map((id): ElementParity => {
    const element = model.elements[id]!;
    const level = levelName(model, element as { readonly levelId?: unknown; readonly partition?: { readonly level: string } });
    const native = natives.get(id)!;

    const globalId = Object.hasOwn(ifcFile.report.globalIds, id) ? ifcFile.report.globalIds[id]! : null;
    const product = globalId ? products.get(globalId) : undefined;
    const ifc: ElementParity["ifc"] = product ? {
      globalId,
      identity: { class: "preserved", detail: `One ${product.entity} with GlobalId ${globalId}.` },
      geometry: compareBounds(native, product.geometry.bounds, toleranceMm, product.geometry.unread),
      relationships: relationships(level, hostOf(element), product, storeys, ifcFile.report.globalIds),
      metadata: product.name
        ? { class: "preserved", detail: `Written as ${product.entity} named ${product.name}, with ${Object.keys(product.properties).length} property sets.` }
        : { class: "reduced", detail: `Written as ${product.entity} with no name, with ${Object.keys(product.properties).length} property sets.` },
    } : {
      globalId,
      identity: { class: globalId ? "unreadable" : "not_carried", detail: globalId ? "The written object could not be read back." : "The IFC writer did not write this element." },
      geometry: { class: globalId ? "unreadable" : "not_carried", detail: "No IFC object to compare." },
      relationships: { class: globalId ? "unreadable" : "not_carried", detail: "No IFC object to compare." },
      metadata: { class: globalId ? "unreadable" : "not_carried", detail: "No IFC object to compare." },
    };

    // One element per DXF: a DXF entity carries no object identity, so the file's scope is the only link back.
    // Centring off: by default a one-element export is moved to the origin, which would leave the common frame.
    const read = readDxf(model, id, false);
    dxfUnit = read.unit;
    const layers = read.layers;
    return {
      id, kind: element.kind, level,
      native: { boundsMm: roundBox(native) },
      ifc,
      dxf: {
        identity: { class: "not_carried", detail: "DXF entities carry no element id or GlobalId. This file was written for this one element." },
        geometry: compareBounds(native, read.box, toleranceMm, read.unreadable),
        relationships: { class: "not_carried", detail: "DXF has no level or storey containment." },
        metadata: layers.length > 0
          ? { class: "reduced", detail: `Only the layer name: ${layers.join(", ")}. No class, name or properties.` }
          : { class: "not_carried", detail: "No layer other than 0, and no class, name or properties." },
      },
    };
  });

  const summary: Record<"ifc" | "dxf", Record<string, Partial<Record<ParityClass, number>>>> = { ifc: {}, dxf: {} };
  for (const row of elements) {
    for (const format of ["ifc", "dxf"] as const) {
      for (const aspect of ["identity", "geometry", "relationships", "metadata"] as const) {
        const cls = row[format][aspect].class;
        const counts = (summary[format][aspect] ??= {});
        counts[cls] = (counts[cls] ?? 0) + 1;
      }
    }
  }
  return {
    modelId: model.modelId,
    revision: model.revision,
    toleranceMm,
    frame: "model_mm_internal_origin",
    ifc: {
      sha256: payloadDigest(ifcFile.bytes),
      schema: step.schemas.join(","),
      units: mmPerUnit === 1
        ? { class: "preserved", detail: "Lengths are millimetres, read back as millimetres." }
        : { class: "preserved", detail: `Lengths are ${mmPerUnit} mm per unit, read back at that scale.` },
    },
    dxf: {
      unit: dxfUnit,
      units: dxfUnit === "mm"
        ? { class: "preserved", detail: "Written in millimetres; the header ($INSUNITS) reads back as millimetres." }
        : { class: "lost", detail: `The header reads back as ${dxfUnit ?? "no unit"}, not millimetres.` },
      defaultFrame: defaultFrame(model, selected[0]!, natives.get(selected[0]!)!, toleranceMm),
    },
    elements,
    summary,
  };
}
