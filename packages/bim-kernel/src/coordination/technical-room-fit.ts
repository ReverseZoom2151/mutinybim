// SPDX-License-Identifier: Apache-2.0
import { canonicalize, sha256HexOf } from "../authorship/canonical";
import { clipSegmentToPolygon, pointInPolygon, signedPolygonArea } from "../drawing/polygon-clip";
import { partFootprint } from "../parts";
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
const edge = (poly: Poly, i: number) => Math.hypot(poly[(i + 1) % poly.length]!.x - poly[i]!.x, poly[(i + 1) % poly.length]!.y - poly[i]!.y);

/** One rectangle per path piece, as wide as the equipment's narrow plan side. */
function corridor(path: readonly Vec2[], width: number): Poly[] {
  return path.slice(1).map((end, i) => {
    const start = path[i]!;
    const len = Math.hypot(end.x - start.x, end.y - start.y);
    const nx = (-(end.y - start.y) / len) * width / 2, ny = ((end.x - start.x) / len) * width / 2;
    return [{ x: start.x + nx, y: start.y + ny }, { x: end.x + nx, y: end.y + ny }, { x: end.x - nx, y: end.y - ny }, { x: start.x - nx, y: start.y - ny }];
  });
}

/** The quarter circle the door leaf sweeps, as a polygon, from the declared hinge and side. */
function swingSector(host: { start: Vec2; end: Vec2 }, door: { position: Vec2; width: number }, hinge: "start" | "end", side: "left" | "right"): Poly {
  const len = Math.hypot(host.end.x - host.start.x, host.end.y - host.start.y);
  const d = { x: (host.end.x - host.start.x) / len, y: (host.end.y - host.start.y) / len };
  const sign = hinge === "end" ? 1 : -1;
  const pivot = { x: door.position.x + sign * d.x * door.width / 2, y: door.position.y + sign * d.y * door.width / 2 };
  const closed = { x: -sign * d.x, y: -sign * d.y };
  const open = side === "left" ? { x: -d.y, y: d.x } : { x: d.y, y: -d.x };
  const arc = Array.from({ length: 9 }, (_, i) => {
    const t = (i / 8) * (Math.PI / 2);
    return { x: pivot.x + door.width * (Math.cos(t) * closed.x + Math.sin(t) * open.x), y: pivot.y + door.width * (Math.cos(t) * closed.y + Math.sin(t) * open.y) };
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

type RemovalStatus = "clear" | "blocked" | "unmeasurable";

/**
 * The declared way out, checked against the same held footprint: the path stays in the plan region, no other placed
 * part sits in the strip as wide as the equipment's narrow side, the door is at least that wide and the path ends at it,
 * and the declared door swing misses the equipment, its service envelopes and other parts.
 */
function removalCheck(model: ModelState, equipment: PartInstance, footprint: Poly | null,
  clearances: readonly { id: string; envelope: Poly | null }[], outline: Poly | null, removal: TechnicalRoomRemovalPath) {
  const door = model.elements[removal.doorId];
  const opening = live(door) && door?.kind === "opening" && door.openingType === "door" ? door : null;
  const host = opening ? model.elements[opening.hostId] : undefined;
  const wall = live(host) && host?.kind === "wall" && readable(host.start) && readable(host.end) &&
    Math.hypot(host.end.x - host.start.x, host.end.y - host.start.y) > EPS_MM ? host : null;
  const doorOk = opening && wall && Number.isFinite(opening.width) && opening.width > 0 && readable(opening.position) ? opening : null;
  const movingWidthMm = footprint ? Math.min(...footprint.map((_, i) => edge(footprint, i)).filter((l) => l > EPS_MM)) : null;
  const path = removal.pathMm;
  const pathReadable = path.length >= 2 && path.every(readable) && path.slice(1).every((p, i) => Math.hypot(p.x - path[i]!.x, p.y - path[i]!.y) > EPS_MM);
  const reasons: string[] = [];
  if (!doorOk) reasons.push("The named door is not a live door hosted in a readable wall.");
  if (!movingWidthMm || !Number.isFinite(movingWidthMm)) reasons.push("The equipment has no measurable plan footprint to move.");
  if (!pathReadable) reasons.push("The path needs 2 to 16 distinct readable plan points.");
  if (!outline) reasons.push("The plan region is not measured.");
  const base = { doorId: removal.doorId, doorVersion: opening?.version ?? null, movingWidthMm };
  if (reasons.length || !doorOk || !wall || !movingWidthMm || !outline) return { ...base, status: "unmeasurable" as RemovalStatus, reasons };

  const others = Object.values(model.elements).flatMap((row) => {
    if (!live(row) || row.kind !== "part" || row.id === equipment.id || row.levelId !== equipment.levelId || row.planned !== undefined) return [];
    const type = model.elements[row.typeId];
    const shape = live(type) && type?.kind === "part_type" && readable(row.position) && Number.isFinite(row.rotationDeg) ? partFootprint(type, row) : null;
    return shape && areaOk(shape) ? [{ id: row.id, shape }] : [];
  });
  const strip = corridor(path, movingWidthMm);
  const blockedBy = others.filter((o) => strip.some((piece) => overlaps(piece, o.shape))).map((o) => o.id).sort();
  const pathInPlan = path.slice(0, -1).every((p, i) => {
    const next = path[i + 1]!;
    const measured = clipSegmentToPolygon(p, next, outline).reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0);
    return pointInPolygon(p, outline, EPS_MM) && Math.hypot(next.x - p.x, next.y - p.y) - measured <= EPS_MM;
  });
  const last = path[path.length - 1]!;
  const endToDoorMm = Math.hypot(last.x - doorOk.position.x, last.y - doorOk.position.y);
  const reachesDoor = endToDoorMm <= Math.max(wall.thickness, 0) / 2 + 50;
  const doorWideEnough = doorOk.width + EPS_MM >= movingWidthMm;
  const sector = swingSector(wall, doorOk, removal.hinge, removal.swingsTo);
  const swingHits = [
    ...(footprint && overlaps(sector, footprint) ? ["equipment"] : []),
    ...clearances.filter((c) => c.envelope && areaOk(c.envelope) && overlaps(sector, c.envelope)).map((c) => c.id),
    ...others.filter((o) => overlaps(sector, o.shape)).map((o) => o.id).sort(),
  ];
  const clear = pathInPlan && reachesDoor && doorWideEnough && !blockedBy.length && !swingHits.length;
  return { ...base, status: (clear ? "clear" : "blocked") as RemovalStatus, reasons,
    path: { inPlan: pathInPlan, endToDoorMm, reachesDoor }, door: { clearWidthMm: doorOk.width, wideEnough: doorWideEnough },
    blockedBy, swing: { hinge: removal.hinge, swingsTo: removal.swingsTo, hits: swingHits } };
}

/** Compare two native regions in one unaltered model. No calculation of code clearance, fabrication fit or approval. */
export function technicalRoomFitSchedule(model: ModelState, spec: TechnicalRoomFitSpec) {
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
      removal: removal ? removalCheck(model, equipment, basis.footprint, clearances, outline, removal) : null,
    };
  });
  return { basis, basisId, variants, review: "geometry_only" as const,
    notChecked: ["clear height and obstructions", "removal path height, turning and floor loading", "service routing and connection", "code compliance and approval"] };
}
