import { measure, type Measure } from "@permitzip/bim-units";
import { executeCommand } from "../commands";
import { roundVec } from "../geometry";
import type { LineEndCommand } from "../joins/end-commands";
import { joinLinesInBox, lineJoinsOf, type LineJoins } from "../joins/solve";
import { networkOf } from "../network";
import { withModelStatePacks } from "../packs/scope";
import { hostedIds } from "../qto/hosted";
import { partsHostedOnWalls } from "../spatial";
import type { ElementId, ModelState, Vec2 } from "../types";
import { SAME_POINT_MM } from "./boundaries/face-walk";
import { boundingElementWords, previewRoomFromWalls } from "./boundaries/preview";
import { boundsRooms } from "./boundaries/rows";

/** A short drafting correction, never a guess at a missing wall or doorway. */
const MAX_GAP_MM = 300;
type End = LineEndCommand["end"];
const ENDS: readonly End[] = ["start", "end"];
const distance = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const cleanupOf = (wall: LineJoins, end: End) => wall.cleanups[end === "start" ? 0 : 1];

export interface WallGapEnd {
  readonly wallId: ElementId;
  readonly label: string;
  readonly end: End;
  readonly at: Vec2;
  readonly fixed: Vec2;
}

/** Identities from the preview, never client-supplied geometry. */
export interface WallGapDirection {
  readonly modelId: string;
  readonly revision: number;
  readonly fromWallId: string;
  readonly fromEnd: End;
  readonly targetWallId: string;
  readonly targetEnd: End;
}

export interface WallGapOption {
  readonly direction: WallGapDirection;
  readonly from: WallGapEnd;
  readonly target: WallGapEnd;
}

type Candidate = { readonly from: WallGapEnd; readonly target: WallGapEnd };
type Accepted = Extract<WallGapRepairPreview, { ok: true }>;

export type WallGapRepairPreview =
  | {
      readonly ok: true;
      readonly from: WallGapEnd;
      readonly target: WallGapEnd;
      readonly gap: Measure;
      readonly changedIds: readonly ElementId[];
      /** Known indexed openings and other references on the two walls, whether or not their records change. */
      readonly reviewIds: readonly ElementId[];
      readonly outline: readonly Vec2[];
      readonly command: LineEndCommand;
      readonly areaM2: number;
      readonly direction?: WallGapDirection;
    }
  | { readonly ok: false; readonly message: string; readonly choices?: readonly WallGapOption[] };

function extendsStraight(from: WallGapEnd, to: WallGapEnd): boolean {
  const length = distance(from.fixed, from.at);
  const dx = (from.at.x - from.fixed.x) / length;
  const dy = (from.at.y - from.fixed.y) / length;
  const x = to.at.x - from.at.x;
  const y = to.at.y - from.at.y;
  return x * dx + y * dy > SAME_POINT_MM && Math.abs(x * dy - y * dx) <= SAME_POINT_MM;
}

function endOf(model: ModelState, wall: LineJoins, end: End): WallGapEnd {
  return { wallId: wall.elementId, label: boundingElementWords(model.elements, wall.elementId), end, at: wall[end], fixed: wall[end === "start" ? "end" : "start"] };
}

/**
 * Ask only on demand, not on hover. The room finder owns the gap witness.
 * Offer one geometry-preserving direction, or two explicitly selectable
 * directions only for the same isolated join and identical room outline.
 * The supplied model is never changed.
 */
export function previewWallGapRepair(model: ModelState, levelId: ElementId, seed: Vec2, direction?: WallGapDirection): WallGapRepairPreview {
  return withModelStatePacks(model, () => {
    if (direction && (direction.modelId !== model.modelId || direction.revision !== model.revision)) {
      return { ok: false, message: "The model changed after these alternatives were checked. Review the gap again." };
    }
    const existing = previewRoomFromWalls(model.elements, levelId, seed);
    if (existing.ok) return { ok: false, message: "The walls around that point already close a room." };
    const witness = existing.gap;
    if (!witness) return { ok: false, message: existing.message };
    const anchor = model.elements[witness.elementId];
    const line = anchor?.kind === "wall" ? lineJoinsOf(model.elements, anchor.id) : null;
    if (!line || line.levelId !== levelId) return { ok: false, message: "The gap is not at an editable wall end on this level." };
    const ends = ENDS.filter((end) => {
      const corners = end === "start" ? [line.outline[0], line.outline[3]] : [line.outline[1], line.outline[2]];
      return cleanupOf(line, end).style === "free" && corners.some((p) => p && distance(p, witness.at) <= SAME_POINT_MM);
    });
    const anchorEnd = ends.length === 1 ? ends[0] : undefined;
    if (!anchorEnd) return { ok: false, message: "That gap is not at one clearly identified free wall end." };

    const here = endOf(model, line, anchorEnd);
    const { x, y } = here.at;
    const local = { minX: x - MAX_GAP_MM, minY: y - MAX_GAP_MM, maxX: x + MAX_GAP_MM, maxY: y + MAX_GAP_MM };
    const candidates: Candidate[] = [];
    for (const id of joinLinesInBox(model.elements, levelId, local)) {
      const other = model.elements[id];
      if (id === line.elementId || other?.kind !== "wall" || !boundsRooms(other, model.elements)) continue;
      const joined = lineJoinsOf(model.elements, id);
      if (!joined || joined.levelId !== levelId) continue;
      for (const end of ENDS) {
        if (cleanupOf(joined, end).style !== "free") continue;
        const there = endOf(model, joined, end);
        const gap = distance(here.at, there.at);
        if (gap <= SAME_POINT_MM || gap > MAX_GAP_MM) continue;
        if (extendsStraight(here, there)) candidates.push({ from: here, target: there });
        if (extendsStraight(there, here)) candidates.push({ from: there, target: here });
      }
    }

    if (candidates.length === 0) return { ok: false, message: "No single short, straight extension between free wall ends fits this gap." };
    if (candidates.length === 1) {
      const candidate = candidates[0]!;
      if (direction && !matches(candidate, direction)) return { ok: false, message: "The chosen direction no longer matches this gap. Review it again." };
      return proveExtension(model, levelId, seed, candidate);
    }
    const [a, b] = candidates;
    const competing = { ok: false, message: "More than one wall extension fits this gap, and the same isolated room could not be verified. Move the wall end yourself." } as const;
    if (candidates.length !== 2 || !a || !b || a.from.wallId !== b.target.wallId || a.from.end !== b.target.end ||
        a.target.wallId !== b.from.wallId || a.target.end !== b.from.end) return competing;
    // These are opposite choices for one joint, not competing nearby joints.
    // Automatically choosing either would assign the missing length to the wrong wall.
    const options = [a, b].sort((x, y) => x.from.wallId < y.from.wallId ? -1 : 1);
    const rehearsals = options.map((candidate) => proveExtension(model, levelId, seed, candidate, true));
    const [first, second] = rehearsals;
    if (!first?.ok || !second?.ok || Math.abs(first.areaM2 - second.areaM2) > 1e-6 ||
        !sameFootprint(first.outline, second.outline)) return competing;
    if (direction) {
      const picked = options.findIndex((candidate) => matches(candidate, direction));
      const verified = rehearsals[picked];
      const candidate = options[picked];
      return verified?.ok && candidate ? { ...verified, direction: directionOf(model, candidate) }
        : { ok: false, message: "The chosen direction no longer matches this gap. Review it again." };
    }
    return {
      ok: false,
      message: "More than one wall extension fits this gap. Choose the wall end you intend to move.",
      choices: options.map((candidate) => ({ ...candidate, direction: directionOf(model, candidate) })),
    };
  });
}

function directionOf(model: ModelState, candidate: Candidate): WallGapDirection {
  return { modelId: model.modelId, revision: model.revision, fromWallId: candidate.from.wallId, fromEnd: candidate.from.end, targetWallId: candidate.target.wallId, targetEnd: candidate.target.end };
}

function matches({ from, target }: Candidate, direction: WallGapDirection): boolean {
  return direction.fromWallId === from.wallId && direction.fromEnd === from.end &&
    direction.targetWallId === target.wallId && direction.targetEnd === target.end;
}

/** Seam positions may differ. The region must agree after removing straight joins. */
function shortRing(points: readonly Vec2[]): readonly Vec2[] {
  return points.filter((p, index) => {
    const a = points[(index + points.length - 1) % points.length]!;
    const b = points[(index + 1) % points.length]!;
    const dx = b.x - a.x, dy = b.y - a.y;
    const d = dx * (p.x - a.x) + dy * (p.y - a.y);
    return d <= 0 || d >= dx * dx + dy * dy ||
      Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) > 1e-4 * Math.hypot(dx, dy);
  });
}

function sameFootprint(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  const x = shortRing(a), y = shortRing(b);
  return x.length >= 3 && x.length === y.length &&
    y.some((_, start) => [1, -1].some((step) =>
      x.every((p, j) => distance(p, y[(start + step * j + y.length) % y.length]!) <= 1e-4)));
}

function proveExtension(model: ModelState, levelId: ElementId, seed: Vec2, candidate: Candidate, explicit = false):
  Accepted | { readonly ok: false; readonly message: string } {
  const { from, target } = candidate;
  const to = roundVec(target.at);
  if (distance(to, target.at) > SAME_POINT_MM || !extendsStraight(from, { ...target, at: to })) {
    return { ok: false, message: "The wall end cannot reach the join without changing direction." };
  }
  const command: LineEndCommand = { type: "move_line_end", elementId: from.wallId, end: from.end, to };
  const wallIds = [from.wallId, target.wallId];
  const mounted = partsHostedOnWalls(model.elements, model.elements, new Set(wallIds)).map((part) => part.id);
  if (explicit && mounted.length > 0) return { ok: false, message: "This alternative may move a mounted part." };
  const moved = executeCommand(model, command);
  if (!moved.ok) return { ok: false, message: moved.error.message };
  const result = previewRoomFromWalls(moved.model.elements, levelId, seed);
  const changedIds = [...moved.changedIds].sort();
  const pureExtension =
    moved.removedIds.length === 0 &&
    moved.removedConnections.length === 0 &&
    moved.addedConnections.length === 0 &&
    changedIds.every((id) => {
      const before = model.elements[id];
      const after = moved.model.elements[id];
      return id === from.wallId || (before?.kind === "opening" && before.hostId === from.wallId) ||
        (before?.kind === "space" && after?.kind === "space" && after.bounds.kind === "bounded" && !after.bounds.open);
    });
  const hostedOpeningsKept = wallIds.every((wallId) => hostedIds(model.elements, wallId).every((id) => {
    const before = model.elements[id];
    if (before?.kind !== "opening") return true;
    const after = moved.model.elements[id];
    return after?.kind === "opening" && before.hostId === after.hostId && before.height === after.height &&
      before.width === after.width && distance(before.position, after.position) <= 1e-4;
  }));
  const afterFrom = lineJoinsOf(moved.model.elements, from.wallId);
  const afterTarget = lineJoinsOf(moved.model.elements, target.wallId);
  const meetsOnly = (wall: LineJoins | null, end: End, otherId: ElementId): boolean => {
    const neighbors = wall && cleanupOf(wall, end).with;
    return neighbors !== null && neighbors.length === 1 && neighbors[0] === otherId;
  };
  if (!pureExtension || !hostedOpeningsKept || !meetsOnly(afterFrom, from.end, target.wallId) || !meetsOnly(afterTarget, target.end, from.wallId)) {
    return { ok: false, message: "Closing this gap needs more than an isolated wall-end extension. Review the nearby elements first." };
  }
  if (!result.ok || ![from.wallId, target.wallId].every((id) => result.boundary.some((edge) => edge.elementId === id))) {
    return { ok: false, message: "That extension does not close the room around the picked point with both walls." };
  }
  if (explicit && changedIds.some((id) => {
    const before = model.elements[id];
    const after = moved.model.elements[id];
    if (before?.kind !== "space" || after?.kind !== "space") return false;
    if (before.bounds.kind !== "bounded" || after.bounds.kind !== "bounded") return true;
    return !sameFootprint(after.bounds.outline, before.bounds.open ? result.outline : before.bounds.outline);
  })) return { ok: false, message: "This alternative changes another room outline." };
  const network = networkOf(model);
  const changed = new Set<string>(changedIds);
  const reviewIds = [...new Set([...mounted, ...wallIds.flatMap((id) => [...hostedIds(model.elements, id), ...network.dependents(id)])])]
    .filter((id) => !changed.has(id)).sort().map((id) => model.elements[id]?.id)
    .filter((id): id is ElementId => id !== undefined);
  return { ok: true, from, target, gap: measure("length", distance(from.at, to), "mm"), changedIds, reviewIds, outline: result.outline, areaM2: result.areaM2, command };
}
