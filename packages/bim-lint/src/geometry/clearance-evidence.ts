import { runOuterSize, sizeHeight, sizeWidth, type ModelState, type RunSegment, type Slab } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { convexHull2, elementShape, type ElementShape } from "../shapes";
import { isConvexRing } from "./area-pieces";
import { aabbOverlap, measurePair } from "./convex";

type Elements = ModelState["elements"];
type NoEvidence =
  | { readonly kind: "unread"; readonly elementId?: string; readonly reason: "missing-element" | "missing-level" | "unreadable-geometry" }
  | { readonly kind: "unsupported"; readonly elementId: string; readonly reason: "same-element" | "unsupported-shape" | "unsupported-pair" };

type NativeMeasurement = {
  readonly kind: "native-solids";
  readonly boundsMeet: boolean;
  /** Overlap is the lint engine's shallowest projected overlap, not a move to resolve it. */
  readonly measurement: { readonly kind: "gap" | "overlap"; readonly length: Measure };
};

type StructuralPair = {
  readonly slabId: string;
  readonly ductId: string;
  readonly ductExterior: "bare" | "includes-wrap" | "unchanged-by-liner";
};

export type ClearanceEvidence =
  | (NativeMeasurement & { readonly basis: "straight-rectangular-lint-solids" })
  | (NativeMeasurement & { readonly basis: "flat-slab-straight-duct-lint-solids"; readonly pair: StructuralPair })
  | { readonly kind: "bounds-only"; readonly basis: "lint-broad-phase-boxes"; readonly boundsMeet: boolean;
      readonly pair?: StructuralPair; readonly reason?: "curved-duct" | "slab-footprint" }
  | NoEvidence;

type DuctBody = { readonly kind: "duct"; readonly shape: ElementShape; readonly rectangular: boolean; readonly insulation: RunSegment["insulation"] };
type SlabBody = { readonly kind: "slab"; readonly shape: ElementShape; readonly convex: boolean };
const finite = (point: { readonly x: number; readonly y: number; readonly z: number }) =>
  Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);

function levelIsRead(elements: Elements, levelId: string): boolean {
  const level = elements[levelId];
  return level?.kind === "level" && Number.isFinite(level.elevationMm);
}

function ductBody(elements: Elements, el: RunSegment): DuctBody | NoEvidence {
  const elementId = el.id;
  if (el.domain !== "duct" || el.flex || (el.size.shape !== "rect" && el.size.shape !== "round" && el.size.shape !== "oval")) {
    return { kind: "unsupported", elementId, reason: "unsupported-shape" };
  }
  if (!levelIsRead(elements, el.levelId)) return { kind: "unread", elementId, reason: "missing-level" };
  const size = runOuterSize(el.size, el.insulation);
  if (!finite(el.start) || !finite(el.end) || ![sizeHeight(size), sizeWidth(size)].every((n) => Number.isFinite(n) && n > 0) ||
      (el.insulation && (!(el.insulation.thicknessMm > 0) || !Number.isFinite(el.insulation.thicknessMm) ||
        (el.insulation.kind !== "wrap" && el.insulation.kind !== "liner")))) {
    return { kind: "unread", elementId, reason: "unreadable-geometry" };
  }
  if (el.start.z !== el.end.z) return { kind: "unsupported", elementId, reason: "unsupported-shape" };
  const shape = elementShape(elements, el, () => null);
  if (!shape || !finite(shape.box.min) || !finite(shape.box.max)) return { kind: "unread", elementId, reason: "unreadable-geometry" };
  return { kind: "duct", shape, rectangular: size.shape === "rect", insulation: el.insulation };
}

function ringDoubleArea(ring: Slab["outline"]): number {
  const origin = ring[0];
  if (!origin) return 0;
  return Math.abs(ring.reduce((area, a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    return area + (a.x - origin.x) * (b.y - origin.y) - (b.x - origin.x) * (a.y - origin.y);
  }, 0));
}

function slabBody(elements: Elements, el: Slab): SlabBody | NoEvidence {
  const elementId = el.id, placement = el.placement;
  if (placement?.kind !== "area" || placement.slope || placement.offsetMm !== 0) {
    return { kind: "unsupported", elementId, reason: "unsupported-shape" };
  }
  if (!levelIsRead(elements, placement.levelId)) return { kind: "unread", elementId, reason: "missing-level" };
  if (!Number.isFinite(el.thickness) || el.thickness <= 0 || el.outline.length < 3 ||
      el.outline.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
    return { kind: "unread", elementId, reason: "unreadable-geometry" };
  }
  const shape = elementShape(elements, el, () => null);
  if (!shape || !finite(shape.box.min) || !finite(shape.box.max) || shape.box.min.x >= shape.box.max.x || shape.box.min.y >= shape.box.max.y) {
    return { kind: "unread", elementId, reason: "unreadable-geometry" };
  }
  const area = ringDoubleArea(el.outline);
  if (!Number.isFinite(area) || area === 0) return { kind: "unread", elementId, reason: "unreadable-geometry" };
  const convex = !placement.holes?.length && el.outline.length <= 32 && isConvexRing(el.outline) &&
    Math.abs(area - ringDoubleArea(convexHull2(el.outline))) <= Math.max(1e-6, area * 1e-12);
  return { kind: "slab", shape, convex };
}

function body(elements: Elements, elementId: string): DuctBody | SlabBody | NoEvidence {
  const el = Object.hasOwn(elements, elementId) ? elements[elementId] : undefined;
  if (!el) return { kind: "unread", elementId, reason: "missing-element" };
  if (el.kind === "run_segment") return ductBody(elements, el);
  if (el.kind === "slab") return slabBody(elements, el);
  return { kind: "unsupported", elementId, reason: "unsupported-shape" };
}

function lenBetween(a: ElementShape, b: ElementShape, boxPrisms: boolean): NativeMeasurement["measurement"] | null {
  const aPieces = a.pieces(), bPieces = b.pieces();
  if ([aPieces, bPieces].some((pieces) => pieces.length !== 1 || pieces.some((piece) =>
    piece.normals.length < 3 || (boxPrisms && piece.normals.length !== 3) || !piece.normals.every(finite) || !piece.points.every(finite)))) return null;
  const pair = measurePair(aPieces, bPieces, Infinity);
  const mm = pair.kind === "gap" ? pair.gapMm : pair.depthMm;
  return Number.isFinite(mm) ? { kind: pair.kind, length: measure("length", mm, "mm") } : null;
}

/** Explain the measured native geometry or the broader boxes. This is not a clearance rule. */
export function measureClearanceEvidence(elements: Elements, first: string, second: string): ClearanceEvidence {
  if (first === second) return { kind: "unsupported", elementId: first, reason: "same-element" };
  const a = body(elements, first);
  if (a.kind === "unread" || a.kind === "unsupported") return a;
  const b = body(elements, second);
  if (b.kind === "unread" || b.kind === "unsupported") return b;
  const boundsMeet = aabbOverlap(a.shape.box, b.shape.box);
  if (a.kind === "duct" && b.kind === "duct") {
    if (a.insulation || b.insulation) return { kind: "unsupported", elementId: a.insulation ? first : second, reason: "unsupported-shape" };
    if (!a.rectangular || !b.rectangular) return { kind: "bounds-only", basis: "lint-broad-phase-boxes", boundsMeet };
    const measurement = lenBetween(a.shape, b.shape, true);
    return measurement ? { kind: "native-solids", basis: "straight-rectangular-lint-solids", boundsMeet, measurement }
      : { kind: "unread", reason: "unreadable-geometry" };
  }
  if (a.kind === "slab" && b.kind === "slab") return { kind: "unsupported", elementId: second, reason: "unsupported-pair" };
  const duct = a.kind === "duct" ? a : b.kind === "duct" ? b : null;
  const slab = a.kind === "slab" ? a : b.kind === "slab" ? b : null;
  if (!duct || !slab) return { kind: "unsupported", elementId: second, reason: "unsupported-pair" };
  const pair: StructuralPair = { ductId: a.kind === "duct" ? first : second, slabId: a.kind === "slab" ? first : second,
    ductExterior: duct.insulation?.kind === "wrap" ? "includes-wrap" : duct.insulation?.kind === "liner" ? "unchanged-by-liner" : "bare" };
  // The native duct renderer facets curved sections. A box can locate a candidate, but not prove a measured gap.
  if (!duct.rectangular || !slab.convex) return { kind: "bounds-only", basis: "lint-broad-phase-boxes", boundsMeet, pair,
    reason: duct.rectangular ? "slab-footprint" : "curved-duct" };
  const measurement = lenBetween(slab.shape, duct.shape, false);
  return measurement ? { kind: "native-solids", basis: "flat-slab-straight-duct-lint-solids", boundsMeet, measurement, pair }
    : { kind: "unread", reason: "unreadable-geometry" };
}
