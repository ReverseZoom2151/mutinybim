import { sizeHeight, sizeWidth, type ModelState } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { elementShape, type ElementShape } from "../shapes";
import { aabbOverlap, measurePair } from "./convex";

type Elements = ModelState["elements"];

type NoEvidence =
  | { readonly kind: "unread"; readonly elementId?: string; readonly reason: "missing-element" | "missing-level" | "unreadable-geometry" }
  | { readonly kind: "unsupported"; readonly elementId: string; readonly reason: "same-element" | "unsupported-shape" };

export type ClearanceEvidence =
  | {
    readonly kind: "native-solids";
    readonly basis: "straight-rectangular-lint-solids";
    readonly boundsMeet: boolean;
    /** Overlap is the lint engine's shallowest projected overlap, not a move to resolve it. */
    readonly measurement: { readonly kind: "gap" | "overlap"; readonly length: Measure };
  }
  | { readonly kind: "bounds-only"; readonly basis: "lint-broad-phase-boxes"; readonly boundsMeet: boolean }
  | NoEvidence;

type Body = { readonly kind: "body"; readonly shape: ElementShape; readonly rectangular: boolean };
const finite = (point: { readonly x: number; readonly y: number; readonly z: number }) =>
  Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);

function ductBody(elements: Elements, elementId: string): Body | NoEvidence {
  const el = Object.hasOwn(elements, elementId) ? elements[elementId] : undefined;
  if (!el) return { kind: "unread", elementId, reason: "missing-element" };
  if (el.kind !== "run_segment" || el.domain !== "duct" || el.flex || el.insulation ||
      (el.size.shape !== "rect" && el.size.shape !== "round" && el.size.shape !== "oval")) {
    return { kind: "unsupported", elementId, reason: "unsupported-shape" };
  }
  const level = elements[el.levelId];
  if (level?.kind !== "level" || !Number.isFinite(level.elevationMm)) {
    return { kind: "unread", elementId, reason: "missing-level" };
  }
  const width = sizeWidth(el.size);
  const height = sizeHeight(el.size);
  if (!finite(el.start) || !finite(el.end) || ![height, width].every((n) => Number.isFinite(n) && n > 0)) {
    return { kind: "unread", elementId, reason: "unreadable-geometry" };
  }
  if (el.start.z !== el.end.z) return { kind: "unsupported", elementId, reason: "unsupported-shape" };
  const shape = elementShape(elements, el, () => null);
  if (!shape || !finite(shape.box.min) || !finite(shape.box.max)) {
    return { kind: "unread", elementId, reason: "unreadable-geometry" };
  }
  return { kind: "body", shape, rectangular: el.size.shape === "rect" };
}

/**
 * Explain a pair using the coordination check's geometry, without running a
 * rule or interpreting its tolerances. Read only the two runs and their levels.
 */
export function measureClearanceEvidence(elements: Elements, first: string, second: string): ClearanceEvidence {
  if (first === second) return { kind: "unsupported", elementId: first, reason: "same-element" };
  const a = ductBody(elements, first);
  if (a.kind !== "body") return a;
  const b = ductBody(elements, second);
  if (b.kind !== "body") return b;
  const boundsMeet = aabbOverlap(a.shape.box, b.shape.box);
  // The check facets circular and oval profiles. Do not report the distance
  // between those facets as a measured clearance between the curved bodies.
  if (!a.rectangular || !b.rectangular) return { kind: "bounds-only", basis: "lint-broad-phase-boxes", boundsMeet };
  const aPieces = a.shape.pieces();
  const bPieces = b.shape.pieces();
  // A rectangular loft should be one prism with three distinct face axes.
  // Do not report a number if the section collapsed at numerical precision.
  if ([aPieces, bPieces].some((pieces) => pieces.length !== 1 ||
    pieces.some((piece) => piece.normals.length !== 3 || !piece.normals.every(finite) || !piece.points.every(finite)))) {
    return { kind: "unread", reason: "unreadable-geometry" };
  }
  const pair = measurePair(aPieces, bPieces, Infinity);
  const mm = pair.kind === "gap" ? pair.gapMm : pair.depthMm;
  if (!Number.isFinite(mm)) return { kind: "unread", reason: "unreadable-geometry" };
  return {
    kind: "native-solids", basis: "straight-rectangular-lint-solids", boundsMeet,
    measurement: { kind: pair.kind, length: measure("length", mm, "mm") },
  };
}
