import { KIND_UNITS, convert } from "@permitzip/bim-units";
import { z } from "zod";
import { elementsOfKind } from "../store";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import type { Command } from "../commands";
import { clipPolygonToConvex, decomposePolygonConvex, type ConvexClipPiece } from "../drawing/polygon-clip";
import { round, roundVec } from "../geometry";
import { boxOf, cleanOutline, outlineAreaMm2, outlineProblem } from "../spaces/space-geometry";
import { normalizeAngleDeg, siteOf } from "../site";
import type { ModelState, Vec2 } from "../types";
import { drawingSiteAlignment, normalizeDrawingFeatures, type AcceptedDrawingCoordinates } from "./coordinate-setup";
import type { DrawingIntakeReceipt } from "./drawing-intake";
import { serviceById } from "../services/registry";
import { sizeFitsDomain } from "../routing/rules";
import { PIPE_MATERIALS } from "../routing/types";

const token = z.string().min(1).max(200).refine((value) => value === value.trim() && !/[\u0000-\u001f]/.test(value));
const length = z.object({ value: z.number().finite().positive(), unit: z.enum(KIND_UNITS.length) }).strict();
const offset = z.object({ value: z.number().finite(), unit: z.enum(KIND_UNITS.length) }).strict();
const routeSection = z.discriminatedUnion("shape", [
  z.object({ shape: z.literal("rect"), width: length, height: length }).strict(),
  z.object({ shape: z.literal("round"), diameter: length }).strict(),
  z.object({ shape: z.literal("pipe"), nominal: length, material: z.enum(PIPE_MATERIALS) }).strict(),
]);
export const nativeDrawingMappingSchema = z.object({
  layers: z.array(z.discriminatedUnion("kind", [
    z.object({ layer: token, kind: z.literal("wall"), thickness: length, height: length }).strict(),
    z.object({ layer: token, kind: z.literal("slab"), thickness: length }).strict(),
    z.object({ layer: token, kind: z.literal("room") }).strict(),
    z.object({ layer: token, kind: z.literal("grid"), label: token.max(40) }).strict(),
    z.object({ layer: token, kind: z.literal("frame_member"), typeId: token, topOffset: offset }).strict(),
    z.object({ layer: token, kind: z.literal("part"), partTypeId: token, baseOffset: offset }).strict(),
    z.object({ layer: token, kind: z.literal("route"), systemId: token, centerOffset: offset, section: routeSection }).strict(),
  ])).min(1).max(100),
  /** Exact local feature keys on the active source revision. An empty set only lists candidates. */
  select: z.array(token).max(50),
  roomLabels: z.array(z.object({ localKey: token, number: token.max(40), name: token.max(120) }).strict()).max(50).optional(),
}).strict().superRefine(({ layers, select, roomLabels }, ctx) => {
  if (new Set(layers.map((rule) => rule.layer)).size !== layers.length) ctx.addIssue({ code: "custom", path: ["layers"], message: "Map a drawing layer only once." });
  if (new Set(select).size !== select.length) ctx.addIssue({ code: "custom", path: ["select"], message: "Select each exact feature key only once." });
  if (roomLabels && new Set(roomLabels.map((row) => row.localKey)).size !== roomLabels.length) ctx.addIssue({ code: "custom", path: ["roomLabels"], message: "Name each exact room feature only once." });
});

type Create = Extract<Command, { type: "create_element" }>;
type Place = Extract<Command, { type: "place_part" }>;
type Route = Extract<Command, { type: "route_run" }>;
type Architecture = Extract<Command, { type: "add_architecture" }>;
type DrawRoom = Omit<Architecture, "rooms"> & { readonly rooms: [Architecture["rooms"][number]] };
export type NativeDrawingCommand = Create | Place | Route | DrawRoom;

export function nativeDrawingTarget(command: NativeDrawingCommand): { readonly id: string; readonly kind: string } {
  switch (command.type) {
    case "create_element": return { id: command.elementId, kind: command.kind };
    case "place_part": return { id: command.partId, kind: "part" };
    case "route_run": return { id: command.idPrefix + "-s1", kind: "run_segment" };
    case "add_architecture": return { id: command.rooms[0].roomId, kind: "room" };
  }
}
type Reason = "layer_not_mapped" | "feature_missing" | "wrong_geometry_for_layer" | "off_level" | "invalid_outline"
  | "other_outline_crosses_or_nests" | "already_present" | "geometry_repeated" | "unsupported_dimensions" | "native_prerequisite_missing" | "grid_label_repeated"
  | "room_label_missing" | "room_number_repeated" | "room_overlap";

type Candidate =
  | { readonly localKey: string; readonly featureId: string; readonly layer: string | null; readonly selected: boolean; readonly state: "proposed"; readonly elementId: string; readonly command: NativeDrawingCommand }
  | { readonly localKey: string; readonly featureId: string | null; readonly layer: string | null; readonly selected: boolean; readonly state: "not_proposed"; readonly reason: Reason; readonly detail?: string };

export interface NativeDrawingProposal {
  readonly format: "mutiny-native-drawing-proposal-1";
  readonly id: string;
  readonly receiptId: string;
  readonly coordinateSetupId: string;
  readonly source: DrawingIntakeReceipt["source"];
  readonly frame: AcceptedDrawingCoordinates["setup"]["frame"];
  readonly levelElevationMm: number;
  readonly modelRevision: ModelState["revision"];
  readonly candidates: readonly Candidate[];
  readonly warnings: readonly string[];
  /** A non-empty explicitly selected batch, or no batch if any selected feature is unsupported. */
  readonly commands: readonly NativeDrawingCommand[];
}

const hash = (value: unknown) => sha256HexOf(canonicalJson(value));
const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const dimensionMm = (value: { value: number; unit: (typeof KIND_UNITS.length)[number] }) => convert(value.value, value.unit, "mm");
const supportedLength = (n: number, max = 10_000) => Number.isFinite(n) && n >= 1 && n <= max;
const boundedOffset = (n: number) => Number.isFinite(n) && Math.abs(n) <= 30_000;

function routeDimensions(section: z.infer<typeof routeSection>): Route["size"] | null {
  if (section.shape === "rect") {
    const width = dimensionMm(section.width), height = dimensionMm(section.height);
    return supportedLength(width) && supportedLength(height) ? { shape: "rect", width, height } : null;
  }
  if (section.shape === "round") {
    const diameter = dimensionMm(section.diameter);
    return supportedLength(diameter) ? { shape: "round", diameter } : null;
  }
  const nominalMm = dimensionMm(section.nominal);
  return supportedLength(nominalMm) ? { shape: "pipe", nominalMm, material: section.material } : null;
}
const MAX_FEATURES = 2_000;
const MIN_LINE_MM = 1;
const LEVEL_EPS_MM = 0.01;
const PLAN_LIMIT_MM = 1e9;
const ROOM_OUTLINE_LIMIT = 128;
type RoomShape = { id: string; bounds: ReturnType<typeof boxOf>; pieces: readonly ConvexClipPiece[] };
function roomOverlap(a: RoomShape, b: RoomShape) {
  // Strict extents and positive clipped area allow ordinary common edges.
  if (a.bounds.minX >= b.bounds.maxX || b.bounds.minX >= a.bounds.maxX || a.bounds.minY >= b.bounds.maxY || b.bounds.minY >= a.bounds.maxY) return false;
  return a.pieces.some((one) => b.pieces.some((two) => {
    const clipped = clipPolygonToConvex(one.vertices, two.vertices);
    if (clipped.length < 3) return false;
    const origin = clipped[0]!;
    return outlineAreaMm2(clipped.map(({ x, y }) => ({ x: x - origin.x, y: y - origin.y }))) > 0.001;
  }));
}

/** Native commands for an explicit DXF review, not changes to an underlay or inference about drafting semantics. */
export function proposeNativeDrawing(model: ModelState, receipt: DrawingIntakeReceipt, coordinates: AcceptedDrawingCoordinates, input: unknown): NativeDrawingProposal {
  const mapping = nativeDrawingMappingSchema.parse(input);
  if (receipt.source.format !== "dxf" || !receipt.source.units || receipt.source.units === "pdf-point" || receipt.source.status === "superseded" || receipt.geometry !== "linework") {
    throw new Error("Use a current reviewed straight DXF with declared length units.");
  }
  if (receipt.features.length > MAX_FEATURES) throw new Error(`The DXF has more than ${MAX_FEATURES} features. Review a smaller issue drawing for native proposals.`);
  const normalized = normalizeDrawingFeatures(receipt, coordinates);
  const level = model.elements[normalized.frame.levelId];
  if (normalized.frame.modelId !== model.modelId || level?.kind !== "level") throw new Error("The accepted coordinate setup names a different model or a missing level.");
  const site = siteOf(model);
  if (canonicalJson(drawingSiteAlignment(site, site.crs?.verticalDatum ?? coordinates.setup.site.verticalDatum)) !== canonicalJson(coordinates.setup.site)) {
    throw new Error("The local site frame changed. Review the coordinates again.");
  }
  const ruleMap = new Map(mapping.layers.map((rule) => [rule.layer, rule]));
  const roomLabels = new Map((mapping.roomLabels ?? []).map((label) => [label.localKey, label]));
  const roomNumbers = new Map<string, number>();
  const roomNumberKey = (number: string) => number.normalize("NFC").trim().toUpperCase();
  for (const { number } of roomLabels.values()) roomNumbers.set(roomNumberKey(number), (roomNumbers.get(roomNumberKey(number)) ?? 0) + 1);
  const selection = new Set(mapping.select);
  const sorted = [...normalized.features].sort((a, b) => lex(a.localKey, b.localKey));
  const usableZ = (z0: number) => Number.isFinite(z0) && Math.abs(z0 - level.elevationMm) <= LEVEL_EPS_MM;
  const usableXY = ({ x, y }: Vec2) => Number.isFinite(x) && Number.isFinite(y) && Math.max(Math.abs(x), Math.abs(y)) <= PLAN_LIMIT_MM;
  const closedBoxes = sorted.filter((feature) => feature.closed && feature.points.length >= 3 && feature.points.every((p) => usableZ(p.z))).map((feature) => ({
    id: feature.id, localKey: feature.localKey, bounds: boxOf(feature.points),
  }));
  const overlaps = (a: ReturnType<typeof boxOf>, b: ReturnType<typeof boxOf>) => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
  const shapes = new Map<string, number>();
  const wallKey = (start: Vec2, end: Vec2) => canonicalJson(["wall", [start, end].sort((a, b) => a.x - b.x || a.y - b.y)]);
  const slabKey = (outline: readonly Vec2[]) => {
    let first = 0;
    for (let i = 1; i < outline.length; i++) {
      const a = outline[i]!, b = outline[first]!;
      if (a.x < b.x || (a.x === b.x && a.y < b.y)) first = i;
    }
    const cycle = [...outline.slice(first), ...outline.slice(0, first)];
    const reverse = [cycle[0], ...cycle.slice(1).reverse()];
    const sequence = [canonicalJson(cycle), canonicalJson(reverse)].sort(lex)[0];
    return canonicalJson(["slab", sequence]);
  };
  const lineKey = (kind: string, start: Vec2, end: Vec2, ...facts: readonly unknown[]) =>
    canonicalJson([kind, [start, end].sort((a, b) => a.x - b.x || a.y - b.y), ...facts]);
  const partKey = (typeId: string, position: Vec2, offsetMm: number) => canonicalJson(["part", typeId, position, offsetMm]);
  const geometryKey = (command: NativeDrawingCommand) => {
    if (command.type === "add_architecture") return canonicalJson(["room", slabKey(command.rooms[0].outline)]);
    if (command.type === "place_part") return partKey(command.typeId, command.position, command.offsetMm ?? 0);
    if (command.type === "route_run") return lineKey("run_segment", command.points[0]!, command.points[1]!,
      command.elevationMm ?? 0, command.system.id);
    const p = command.placement;
    if (p.kind === "line") return command.kind === "wall" ? wallKey(p.start, p.end) :
      lineKey(command.kind, p.start, p.end, command.baseOffsetMm ?? 0);
    if (p.kind === "area") return slabKey(p.outline);
    return canonicalJson([command.kind, p]);
  };
  const existingGridLabels = new Set<string>();
  const proposedGridLabels = new Map<string, number>();
  const already = new Set<string>();
  for (const row of elementsOfKind(model.elements, "wall", "slab")) {
    const frame = row.placement?.levelId ?? row.partition?.level;
    if (frame !== level.id && frame !== level.name) continue;
    already.add(row.kind === "wall" ? wallKey(row.start, row.end) : slabKey(row.outline));
  }
  for (const row of elementsOfKind(model.elements, "grid", "beam", "part", "run_segment")) {
    if (row.kind === "grid") existingGridLabels.add(row.label.trim());
    if (row.kind === "part") {
      if (row.levelId === level.id) already.add(partKey(row.typeId, row.position, row.offsetMm));
      continue;
    }
    if (row.kind === "run_segment") {
      if (row.levelId === level.id && row.start.z === row.end.z) already.add(lineKey(row.kind, { x: row.start.x, y: row.start.y },
        { x: row.end.x, y: row.end.y }, row.start.z, row.systemId));
      continue;
    }
    const frame = row.placement?.levelId ?? row.partition?.level;
    if (frame !== level.id && frame !== level.name) continue;
    const placement = row.placement;
    if (placement?.kind !== "line" || placement.startOffsetMm !== placement.endOffsetMm) continue;
    already.add(lineKey(row.kind, row.start, row.end, placement.startOffsetMm));
  }
  const roomLines = sorted.filter((feature) => feature.layer !== null && ruleMap.get(feature.layer)?.kind === "room");
  if (roomLines.length > ROOM_OUTLINE_LIMIT) throw new Error("Review at most 128 features on mapped room layers at a time.");
  const declaredRooms = new Map<string, RoomShape>();
  for (const feature of roomLines) if (feature.closed && feature.kind === "polyline" && feature.points.length <= 64
    && feature.points.every((p) => usableZ(p.z) && usableXY(p))) {
    const outline = cleanOutline(feature.points.map(roundVec));
    if (!outlineProblem(outline) && new Set(outline.map((p) => canonicalJson(p))).size === outline.length) {
      const pieces = decomposePolygonConvex(outline);
      if (pieces.length) declaredRooms.set(feature.localKey, { id: feature.localKey, bounds: boxOf(outline), pieces });
    }
  }
  const nativeRooms = roomLines.length ? elementsOfKind(model.elements, "room").filter((room) => {
    const frame = room.placement?.levelId ?? room.partition?.level;
    return frame === level.id || frame === level.name;
  }) : [];
  const priorRooms = new Set(nativeRooms.map((room) => roomNumberKey(room.number)));
  const priorRoomShapes = nativeRooms.flatMap((room): RoomShape[] => room.outline.length >= 3
    ? [{ id: room.id, bounds: boxOf(room.outline), pieces: decomposePolygonConvex(room.outline) }] : []);
  const draft: Candidate[] = sorted.map((feature) => {
    const base = { localKey: feature.localKey, featureId: feature.id, layer: feature.layer, selected: selection.has(feature.localKey) };
    const refusal = (reason: Reason, detail?: string): Candidate => ({ ...base, state: "not_proposed", reason, ...(detail ? { detail } : {}) });
    const rule = feature.layer === null ? undefined : ruleMap.get(feature.layer);
    if (!rule) return refusal("layer_not_mapped");
    if (feature.points.some((p) => !usableZ(p.z))) return refusal("off_level", "This linework is not in the accepted storey's elevation plane.");
    if (feature.points.some((p) => !usableXY(p))) return refusal("wrong_geometry_for_layer", "Coordinates exceed the supported native range.");
    const points = feature.points.map(roundVec);
    const id = "cad-native-" + hash([receipt.id, normalized.coordinateSetupId, feature.id, rule]).slice(0, 40);
    const baseCommand = { type: "create_element" as const, levelId: level.id, elementId: id };
    let command: NativeDrawingCommand;
    if (rule.kind === "room") {
      const shape = declaredRooms.get(feature.localKey);
      if (!shape) return refusal("invalid_outline", "Use a simple closed room outline with at most 64 straight vertices.");
      const label = roomLabels.get(feature.localKey);
      if (!label) return refusal("room_label_missing", "Supply the confirmed number and name for this exact room feature.");
      if (priorRooms.has(roomNumberKey(label.number)) || (roomNumbers.get(roomNumberKey(label.number)) ?? 0) > 1) {
        return refusal("room_number_repeated", "Use a distinct reviewed room number on this level.");
      }
      const other = [...declaredRooms.values(), ...priorRoomShapes].find((candidate) => candidate !== shape && roomOverlap(shape, candidate));
      if (other) return refusal("room_overlap", "The room outline overlaps " + other.id + ". Review those outlines separately.");
      command = { type: "add_architecture", levelId: level.id, walls: [], openings: [], casework: [],
        rooms: [{ roomId: id, number: label.number, name: label.name, outline: cleanOutline(points) }] };
    } else if (rule.kind === "slab") {
      const thicknessMm = dimensionMm(rule.thickness);
      if (!supportedLength(thicknessMm)) return refusal("unsupported_dimensions", "Thickness must resolve to 1–10,000 mm.");
      if (!feature.closed || feature.kind !== "polyline" || points.length > 64) return refusal("wrong_geometry_for_layer", "Use a closed straight outline of at most 64 vertices.");
      const outline: Vec2[] = cleanOutline(points);
      const problem = outlineProblem(outline);
      if (problem || new Set(outline.map((p) => canonicalJson(p))).size !== outline.length) return refusal("invalid_outline", problem ?? "This outline repeats a nonconsecutive corner.");
      const bounds = boxOf(outline);
      const other = closedBoxes.find((row) => row.id !== feature.id && overlaps(row.bounds, bounds));
      if (other) return refusal("other_outline_crosses_or_nests", "Closed feature " + other.localKey + " overlaps this outline's envelope. This profile does not infer holes or overlapping outlines.");
      command = { ...baseCommand, kind: "slab", placement: { kind: "area", outline }, size: { thicknessMm } };
    } else {
      const [start, end] = points;
      if (feature.closed || points.length !== 2 || !start || !end || Math.hypot(end.x - start.x, end.y - start.y) < MIN_LINE_MM) {
        return refusal("wrong_geometry_for_layer", "Use two distinct endpoints on one straight open feature.");
      }
      const placement = { kind: "line" as const, start, end };
      switch (rule.kind) {
        case "wall": {
          const thicknessMm = dimensionMm(rule.thickness);
          const heightMm = dimensionMm(rule.height);
          if (!supportedLength(thicknessMm)) return refusal("unsupported_dimensions", "Thickness must resolve to 1–10,000 mm.");
          if (!supportedLength(heightMm, 100_000)) return refusal("unsupported_dimensions", "Height must resolve to 1–100,000 mm.");
          command = { ...baseCommand, kind: "wall", placement, size: { thicknessMm, heightMm } };
          break;
        }
        case "grid":
          if (existingGridLabels.has(rule.label)) return refusal("already_present", "A native grid already uses the explicitly reviewed label.");
          command = { ...baseCommand, kind: "grid", placement, label: rule.label };
          proposedGridLabels.set(rule.label, (proposedGridLabels.get(rule.label) ?? 0) + 1);
          break;
        case "frame_member": {
          const profile = model.elements[rule.typeId];
          if (profile?.kind !== "element_type" || !profile.forKinds?.includes("beam") || !profile.classId) {
            return refusal("native_prerequisite_missing", "Choose an already-stored beam type with its explicit native profile and class.");
          }
          const baseOffsetMm = round(dimensionMm(rule.topOffset));
          if (!boundedOffset(baseOffsetMm)) return refusal("unsupported_dimensions", "The reviewed beam top offset must be within ±30,000 mm.");
          command = { ...baseCommand, kind: "beam", placement, classId: profile.classId, typeId: profile.id, baseOffsetMm };
          break;
        }
        case "part": {
          const type = model.elements[rule.partTypeId];
          if (type?.kind !== "part_type") return refusal("native_prerequisite_missing", "Choose an already-stored native part type for the reviewed placement marker.");
          const offsetMm = round(dimensionMm(rule.baseOffset));
          if (!boundedOffset(offsetMm)) return refusal("unsupported_dimensions", "The reviewed part base offset must be within ±30,000 mm.");
          const rotationDeg = normalizeAngleDeg(Math.atan2(end.y - start.y, end.x - start.x) * (180 / Math.PI));
          command = { type: "place_part", partId: id, levelId: level.id, typeId: type.id, position: start, offsetMm, rotationDeg };
          break;
        }
        case "route": {
          const system = model.elements[rule.systemId];
          const size = routeDimensions(rule.section);
          if (!size) return refusal("unsupported_dimensions", "The reviewed route section must resolve to 1–10,000 mm.");
          if (system?.kind !== "mep_system" || !sizeFitsDomain(size, system.domain)) {
            return refusal("native_prerequisite_missing", "Choose an already-authored native system that carries the reviewed service domain.");
          }
          if (size.shape === "pipe" && serviceById(system.systemKind)?.regime !== "pressure") return refusal("wrong_geometry_for_layer", "Only a reviewed level pressure-pipe run is placed from a 2D centreline. Other services need a separate route review.");
          const elevationMm = round(dimensionMm(rule.centerOffset));
          if (!boundedOffset(elevationMm)) return refusal("unsupported_dimensions", "The reviewed centre offset must be within ±30,000 mm.");
          command = { type: "route_run", idPrefix: id, levelId: level.id, domain: system.domain, system: { id: system.id, kind: system.systemKind },
            elevationMm, size, points: [start, end], insulation: null, ...(size.shape === "pipe" ? { slopeInPerFt: 0 } : {}) };
          break;
        }
      }
    }
    const target = nativeDrawingTarget(command);
    if (model.elements[target.id]) return refusal("already_present", "This exact drawing feature was already materialized.");
    const key = geometryKey(command);
    if (already.has(key)) return refusal("already_present", "This geometry is already represented by a native record on the accepted storey.");
    shapes.set(key, (shapes.get(key) ?? 0) + 1);
    return { ...base, state: "proposed", elementId: target.id, command };
  });
  const candidates = draft.map((row): Candidate => {
    if (row.state !== "proposed") return row;
    const repeatedGridLabel = row.command.type === "create_element" && row.command.kind === "grid"
      && (proposedGridLabels.get(row.command.label ?? "") ?? 0) > 1;
    if (!repeatedGridLabel && (shapes.get(geometryKey(row.command)) ?? 0) < 2) return row;
    const { elementId: _id, command: _command, ...base } = row;
    return { ...base, state: "not_proposed", reason: repeatedGridLabel ? "grid_label_repeated" : "geometry_repeated",
      detail: repeatedGridLabel ? "Map each grid label to one reviewed drawing feature." : "More than one mapped feature proposes the same native geometry." };
  });
  const found = new Set(sorted.map((row) => row.localKey));
  for (const localKey of [...selection].sort(lex)) if (!found.has(localKey)) candidates.push({ localKey, featureId: null, layer: null, selected: true, state: "not_proposed", reason: "feature_missing" });
  const picked = candidates.filter((row) => row.selected);
  const commands = picked.every((row) => row.state === "proposed") ? picked.flatMap((row) => row.state === "proposed" ? [row.command] : []) : [];
  const warnings = [...receipt.warnings, ...receipt.references.map((ref) => `External reference ${ref.name} was not materialized (${ref.state}).`)];
  if (roomLines.length) warnings.push("Room outlines use explicit names and numbers. They do not establish wall coverage, occupancy, egress or an authoritative area schedule.");
  const result = {
    format: "mutiny-native-drawing-proposal-1" as const, receiptId: receipt.id, coordinateSetupId: normalized.coordinateSetupId, source: normalized.source,
    frame: normalized.frame, levelElevationMm: level.elevationMm, modelRevision: model.revision, candidates, warnings, commands,
  };
  return { ...result, id: `native-drawing:${hash(result)}` };
}
