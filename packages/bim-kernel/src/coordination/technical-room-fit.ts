// SPDX-License-Identifier: Apache-2.0
import { canonicalize, sha256HexOf } from "../authorship/canonical";
import { clipSegmentToPolygon, pointInPolygon, signedPolygonArea } from "../drawing/polygon-clip";
import { partFootprint } from "../parts";
import { levelOf } from "../fields/providers/level-room";
import { portInfoIn } from "../routing/levels-across";
import { outlineProblem, spaceLabel } from "../spaces/space-geometry";
import { partBaseMm, partClearances, partFloorMm } from "../spatial";
import { placeClearance, type PlacedClearance } from "../part-model/clearance";
import type { BimElement, ModelState, PartInstance, Vec2 } from "../types";

export interface TechnicalRoomFitSpec {
  readonly equipmentId: string;
  /** One or more existing plan, sheet or calibrated drawing records shared by both variants. */
  readonly drawingBasisIds: readonly string[];
  readonly inletIds: readonly string[];
  /** Requested native clearance ids. An empty list means no stated service envelope, not unrestricted fit. */
  readonly clearanceIds: readonly string[];
  /** Each variant may declare one way out for the equipment through a door (absent: the way out is not checked). */
  readonly variants: readonly { readonly name: string; readonly regionId: string; readonly removal?: TechnicalRoomRemovalPath }[];
}

/** A declared way out for the held equipment through one door: the centreline path and how the door leaf swings. */
export interface TechnicalRoomRemovalPath {
  readonly doorId: string;
  /** From the equipment to the inside face of the door, in plan, 2 to 16 points. */
  readonly pathMm: readonly Vec2[];
  /** The jamb the leaf hangs on, by the host wall's start or end. */
  readonly hinge: "start" | "end";
  /** The side of the host wall (looking from its start to its end) the leaf opens into. */
  readonly swingsTo: "left" | "right";
}

type Poly = readonly Vec2[];
const overlaps = (a: Poly, b: Poly) => [[a, b], [b, a]].some(([p, q]) => p!.some((point, i) => {
  const next = p![(i + 1) % p!.length]!;
  return clipSegmentToPolygon(point, next, q!).some(([s, e]) => Math.hypot(e.x - s.x, e.y - s.y) > EPS_MM);
}));
const dot = (a: Vec2, b: Vec2) => a.x * b.x + a.y * b.y;
const delta = (a: Vec2, b: Vec2) => ({ x: a.x - b.x, y: a.y - b.y });
const normal = (u: Vec2) => ({ x: -u.y, y: u.x });
const unit = (a: Vec2, b: Vec2) => {
  const d = delta(b, a), length = Math.hypot(d.x, d.y);
  return { x: d.x / length, y: d.y / length };
};
const projectedWidth = (shape: Poly, axis: Vec2) => {
  const projection = shape.map((p) => dot(p, axis));
  return Math.max(...projection) - Math.min(...projection);
};
const readableLine = (a: Vec2, b: Vec2) => readable(a) && readable(b) && Math.hypot(b.x - a.x, b.y - a.y) > EPS_MM;
const widthOk = (width: number) => Number.isFinite(width) && width > EPS_MM;

function strip(start: Vec2, end: Vec2, width: number): Poly {
  const n = normal(unit(start, end));
  const dx = n.x * width / 2, dy = n.y * width / 2;
  return [{ x: start.x + dx, y: start.y + dy }, { x: end.x + dx, y: end.y + dy },
    { x: end.x - dx, y: end.y - dy }, { x: start.x - dx, y: start.y - dy }];
}

/** The quarter circle the door leaf sweeps, as a polygon, from the declared hinge and side. */
function swingSector(host: { start: Vec2; end: Vec2 }, door: { position: Vec2; width: number }, hinge: "start" | "end", side: "left" | "right"): Poly {
  const len = Math.hypot(host.end.x - host.start.x, host.end.y - host.start.y);
  const d = { x: (host.end.x - host.start.x) / len, y: (host.end.y - host.start.y) / len };
  const sign = hinge === "end" ? 1 : -1;
  const pivot = { x: door.position.x + sign * d.x * door.width / 2, y: door.position.y + sign * d.y * door.width / 2 };
  const closed = { x: -sign * d.x, y: -sign * d.y };
  const open = side === "left" ? { x: -d.y, y: d.x } : { x: d.y, y: -d.x };
  // Circumscribe the arc so the sampled chords cannot miss a conflict at the curved edge.
  const radius = door.width / Math.cos(Math.PI / 32);
  const arc = Array.from({ length: 9 }, (_, i) => {
    const t = (i / 8) * (Math.PI / 2);
    return { x: pivot.x + radius * (Math.cos(t) * closed.x + Math.sin(t) * open.x), y: pivot.y + radius * (Math.cos(t) * closed.y + Math.sin(t) * open.y) };
  });
  return [pivot, ...arc];
}

type FitStatus = "inside_plan" | "crosses_plan" | "unmeasurable";
type EnvelopeCheck = { readonly status: FitStatus; readonly reason?: string };
const EPS_MM = 0.001;
const named = (value: string) => typeof value === "string" && value.trim().length > 0;
const live = (row: BimElement | undefined) => row !== undefined && !("deleted" in row && row.deleted);
const readable = (p: Vec2) => Number.isFinite(p.x) && Number.isFinite(p.y);
const areaOk = (poly: readonly Vec2[]) => poly.length >= 3 && poly.every(readable) && Math.abs(signedPolygonArea(poly)) > 1e-6;
const goodKeys = (keys: readonly string[], min: number, max: number) => Array.isArray(keys) && keys.length >= min && keys.length <= max &&
  keys.every(named) && new Set(keys).size === keys.length;

function inside(outline: readonly Vec2[], envelope: readonly Vec2[]): boolean {
  return envelope.every((point, i) => {
    const next = envelope[(i + 1) % envelope.length]!;
    if (!pointInPolygon(point, outline, EPS_MM)) return false;
    const measured = clipSegmentToPolygon(point, next, outline).reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0);
    return Math.hypot(next.x - point.x, next.y - point.y) - measured <= EPS_MM;
  });
}

function checkEnvelope(outline: readonly Vec2[] | null, envelope: readonly Vec2[] | null, missing: string): EnvelopeCheck {
  if (!outline) return { status: "unmeasurable", reason: "There is no readable closed plan region on the equipment's level." };
  if (!envelope || !areaOk(envelope)) return { status: "unmeasurable", reason: missing };
  return { status: inside(outline, envelope) ? "inside_plan" : "crosses_plan" };
}

/** Use the proven enclosure for an uncertified sweep; tested-state bounds alone cannot establish fit. */
function fitClearance(model: ModelState, native: PlacedClearance, equipment: PartInstance) {
  if (!native.uncertified) {
    return { envelope: native.corners, heightBandMm: { bottom: native.bottomMm, top: native.topMm }, missing: null };
  }
  if (!native.reach) {
    return { envelope: null, heightBandMm: null, missing: "The full travel is not measurable because it has no proven reach." };
  }
  const provenReach = placeClearance({ ...native, ...native.reach }, equipment, partBaseMm(model, equipment), partFloorMm(model, equipment));
  return {
    envelope: provenReach.corners,
    heightBandMm: { bottom: provenReach.bottomMm, top: provenReach.topMm },
    missing: null,
  };
}

type RemovalStatus = "no_modeled_conflict" | "blocked" | "unmeasurable";

/** Only transverse strips at the held orientation and a declared swing in plan, not a swept body or hardware model. */
function removalCheck(model: ModelState, equipment: PartInstance, footprint: Poly | null,
  clearances: readonly { id: string; envelope: Poly | null }[], outline: Poly | null, removal: TechnicalRoomRemovalPath,
  obstaclesComplete: boolean) {
  const door = model.elements[removal.doorId];
  const opening = live(door) && door?.kind === "opening" && door.openingType === "door" ? door : null;
  const host = opening ? model.elements[opening.hostId] : undefined;
  const wall = live(host) && host?.kind === "wall" && readableLine(host.start, host.end) && widthOk(host.thickness) ? host : null;
  const doorOk = opening && wall && widthOk(opening.width) && readable(opening.position) ? opening : null;
  const path = removal.pathMm;
  const pathReadable = path.length >= 2 && path.every(readable) && path.slice(1).every((p, i) => readableLine(path[i]!, p));
  const reasons: string[] = [];
  if (!doorOk) reasons.push("The named door is not a live door hosted in a readable wall.");
  if (wall && (levelOf(model.elements, wall)?.id !== equipment.levelId)) {
    reasons.push("The named door's wall is not known to be on the equipment's level.");
  }
  if (!footprint) reasons.push("The equipment has no measurable plan footprint to move.");
  if (!pathReadable) reasons.push("The path needs 2 to 16 distinct readable plan points.");
  if (!outline) reasons.push("The plan region is not measured.");
  const base = { doorId: removal.doorId, doorVersion: opening?.version ?? null, wallVersion: wall?.version ?? null };
  if (reasons.length || !doorOk || !wall || !footprint || !outline) return { ...base, status: "unmeasurable" as RemovalStatus, reasons };

  const unreadableObstacleIds: string[] = [];
  const others = Object.values(model.elements).flatMap((row) => {
    if (!live(row)) return [];
    let shape: Poly | null = null;
    if (row.kind === "part" && row.id !== equipment.id && row.levelId === equipment.levelId && row.planned === undefined) {
      const type = model.elements[row.typeId];
      if (live(type) && type?.kind === "part_type" && readable(row.position) && Number.isFinite(row.rotationDeg)) {
        shape = partFootprint(type, row);
      }
    } else if (row.kind === "wall" && row.id !== wall.id) {
      const level = levelOf(model.elements, row);
      if (level && level.id !== equipment.levelId) return [];
      if (level && readableLine(row.start, row.end) && widthOk(row.thickness)) shape = strip(row.start, row.end, row.thickness);
    } else {
      return [];
    }
    if (shape && areaOk(shape)) return [{ id: row.id, shape }];
    unreadableObstacleIds.push(row.id);
    return [];
  });
  const pieces = path.slice(1).map((end, i) => {
    const start = path[i]!;
    const widthMm = projectedWidth(footprint, normal(unit(start, end)));
    return { widthMm, shape: strip(start, end, widthMm) };
  });
  const startsAtEquipment = pointInPolygon(path[0]!, footprint, EPS_MM);
  const inPlan = pieces.every(({ shape }) => inside(outline, shape));
  const blockedBy = others.filter((o) => pieces.some((piece) => overlaps(piece.shape, o.shape))).map((o) => o.id).sort();
  const axis = unit(wall.start, wall.end);
  const offset = delta(path[path.length - 1]!, doorOk.position);
  const endToDoorMm = Math.hypot(offset.x, offset.y);
  const alongOffsetMm = Math.abs(dot(offset, axis));
  const faceDistanceMm = Math.abs(dot(offset, normal(axis)));
  const priorFaceDistance = dot(delta(path[path.length - 2]!, doorOk.position), normal(axis));
  const reachesDoor = faceDistanceMm <= wall.thickness / 2 + EPS_MM && alongOffsetMm <= doorOk.width / 2 + EPS_MM &&
    Math.abs(priorFaceDistance) > wall.thickness / 2 + EPS_MM &&
    priorFaceDistance * dot(offset, normal(axis)) >= -EPS_MM;
  const requiredWidthMm = projectedWidth(footprint, axis);
  const wideEnough = alongOffsetMm + requiredWidthMm / 2 <= doorOk.width / 2 + EPS_MM;
  const operation = doorOk.values?.["architecture.door_operation"];
  const compatibleSwing = operation === undefined || operation === "SINGLE_SWING_LEFT" || operation === "SINGLE_SWING_RIGHT";
  const sector = compatibleSwing ? swingSector(wall, doorOk, removal.hinge, removal.swingsTo) : null;
  const swingHits = sector ? [
    ...(overlaps(sector, footprint) ? [equipment.id] : []),
    ...clearances.filter((c) => c.envelope && areaOk(c.envelope) && overlaps(sector, c.envelope)).map((c) => c.id),
    ...others.filter((o) => overlaps(sector, o.shape)).map((o) => o.id).sort(),
  ] : null;
  if (!startsAtEquipment) reasons.push("The path does not start on the equipment's held footprint.");
  if (!inPlan) reasons.push("A modeled path strip extends outside the plan region.");
  if (!reachesDoor) reasons.push("The path does not reach the named door in plan.");
  if (!wideEnough) reasons.push("The equipment's projected width and approach offset do not fit the door's nominal width.");
  if (blockedBy.length) reasons.push("A modeled part or wall intersects a path strip.");
  if (swingHits?.length) reasons.push("The declared swing intersects a modeled part, wall or service envelope.");
  const blocked = reasons.length > 0;
  if (!compatibleSwing) reasons.push("The named door records a different operation; the declared single-leaf swing was not evaluated.");
  if (!obstaclesComplete) reasons.push("The script did not read all parts, part types, openings and walls; other obstructions may be missing.");
  if (unreadableObstacleIds.length) reasons.push("Some same-level parts or walls have no measurable footprint.");
  if (clearances.some((c) => !c.envelope || !areaOk(c.envelope))) reasons.push("Some named service envelopes are not measurable against the swing.");
  return {
    ...base, status: (blocked ? "blocked" : reasons.length ? "unmeasurable" : "no_modeled_conflict") as RemovalStatus, reasons,
    movingWidthMm: Math.max(...pieces.map((piece) => piece.widthMm)), path: { startsAtEquipment, inPlan, endToDoorMm, reachesDoor },
    door: { nominalWidthMm: doorOk.width, requiredWidthMm, alongOffsetMm, wideEnough },
    blockedBy, unreadableObstacleIds: unreadableObstacleIds.sort(),
    swing: swingHits ? { basis: "declared_single_leaf" as const, hinge: removal.hinge, swingsTo: removal.swingsTo, hits: swingHits } : null,
  };
}

/** Compare two native regions in one unaltered model. No calculation of code clearance, fabrication fit or approval. */
export function technicalRoomFitSchedule(model: ModelState, spec: TechnicalRoomFitSpec, options: { readonly obstaclesComplete?: boolean } = {}) {
  if (spec.variants?.some((row) => row.removal && (!named(row.removal.doorId) || !Array.isArray(row.removal.pathMm) ||
      row.removal.pathMm.length < 2 || row.removal.pathMm.length > 16 || !["start", "end"].includes(row.removal.hinge) ||
      !["left", "right"].includes(row.removal.swingsTo)))) {
    throw new Error("A removal path names one door, 2 to 16 plan points, the hinge end (start or end) and the side the door swings to (left or right).");
  }
  if (!goodKeys(spec.drawingBasisIds, 1, 16) || !goodKeys(spec.inletIds, 1, 32) || !goodKeys(spec.clearanceIds, 0, 64) ||
      !Array.isArray(spec.variants) || spec.variants.length !== 2 ||
      !goodKeys(spec.variants.map((row) => row.name.trim().toLowerCase()), 2, 2) ||
      !goodKeys(spec.variants.map((row) => row.regionId), 2, 2)) throw new Error("Name two distinct native plan regions and variants, the shared drawing basis, and the equipment inlets and clearances to check.");

  const drawingBasis = spec.drawingBasisIds.map((id) => {
    const row = model.elements[id];
    if (!live(row) || !row || !(row.kind === "view" || row.kind === "sheet" || (row.kind === "drawing_underlay" && row.calibration))) {
      throw new Error("Pin an existing plan view, sheet or calibrated drawing in the common model.");
    }
    return { elementId: id, version: row.version, ...(row.kind === "drawing_underlay" ? { source: row.source, calibration: row.calibration } : {}) };
  });
  const equipment = model.elements[spec.equipmentId];
  if (!live(equipment) || equipment?.kind !== "part") throw new Error("Choose one live placed equipment part for both regions.");
  const type = model.elements[equipment.typeId];
  const level = model.elements[equipment.levelId];
  const placed = live(type) && type?.kind === "part_type" && level?.kind === "level" && equipment.planned === undefined &&
    readable(equipment.position) && Number.isFinite(equipment.rotationDeg);
  // The model's existing plan bounds are a conservative envelope, not a clash calculation against a solid.
  const footprint = placed ? partFootprint(type, equipment) : null;
  const requiredClearances = placed ? partClearances(model, equipment) : [];
  const clearances = spec.clearanceIds.map((id) => {
    const native = requiredClearances.find((row) => row.id === id);
    const fit = native && placed ? fitClearance(model, native, equipment) : null;
    return { id, envelope: fit?.envelope ?? null, heightBandMm: fit?.heightBandMm ?? null,
      missing: fit?.missing ?? "The named service envelope is absent or not measurable in plan." };
  });
  const inlets = spec.inletIds.map((id) => {
    const pin = placed ? portInfoIn(model.elements, { elementId: equipment.id, port: id }, equipment.levelId) : null;
    return { id, atMm: pin && readable(pin.position) && Number.isFinite(pin.position.z) ? { ...pin.position } : null,
      direction: pin && readable(pin.direction) && Number.isFinite(pin.direction.z) ? { ...pin.direction } : null };
  });
  const basis = { modelId: model.modelId, revision: model.revision, drawingBasis, equipment: { id: equipment.id, version: equipment.version,
    mark: equipment.mark, typeId: equipment.typeId, typeVersion: type?.version ?? null, levelId: equipment.levelId,
    positionMm: equipment.position, orientationDeg: Number.isFinite(equipment.rotationDeg) ? equipment.rotationDeg : null },
    footprint: footprint && areaOk(footprint) ? footprint : null, inlets,
    clearances: clearances.map(({ id, envelope, heightBandMm }) => ({ id, envelope, heightBandMm })) };
  const basisId = `sha256:${sha256HexOf(canonicalize(["room-fit-v1", basis]))}`;
  const variants = spec.variants.map(({name, regionId, removal}) => {
    const row = model.elements[regionId];
    const space = live(row) && row?.kind === "space" ? row : null;
    const zone = live(row) && row?.kind === "zone" && row.purpose === "firm:fit_review_region" ? row : null;
    const bounds = space?.bounds;
    const raw = space?.levelId === equipment.levelId && (bounds?.kind === "outline" || (bounds?.kind === "bounded" && !bounds.open))
      ? bounds.outline : zone?.bounds?.kind === "outline" && zone.bounds.levelId === equipment.levelId ? zone.bounds.outline : null;
    // Work on small reviewed native outlines only. Multi-room unions, holes and a retained open outline are not presumed measurable.
    const outline = raw && raw.length <= 256 && !outlineProblem(raw) ? raw : null;
    return { name, regionId, regionName: space ? spaceLabel(space) : zone?.name ?? null, regionVersion: space?.version ?? zone?.version ?? null, outline,
      footprint: checkEnvelope(outline, basis.footprint, "The part has no measurable placed plan footprint."),
      inlets: inlets.map(({ id, atMm }): EnvelopeCheck & { readonly id: string } => !outline || !atMm ? {
        id, status: "unmeasurable", reason: !outline ? "The plan region is not measured." : "This named inlet has no readable position.",
      } : { id, status: pointInPolygon(atMm, outline, EPS_MM) ? "inside_plan" : "crosses_plan" }),
      clearances: clearances.length ? clearances.map(({ id, envelope, missing }) => ({ id, ...checkEnvelope(outline, envelope, missing) }))
        : [{ id: null, status: "unmeasurable" as const, reason: "No service clearance was declared." }],
      removal: removal ? removalCheck(model, equipment, basis.footprint, clearances, outline, removal, options.obstaclesComplete !== false) : null,
    };
  });
  return { basis, basisId, variants, review: "geometry_only" as const,
    notChecked: ["clear height and obstructions", "removal height, actual door hardware and clear opening, turning, full swept body and floor loading", "obstructions other than modeled parts and walls", "service routing and connection", "code compliance and approval"] };
}
