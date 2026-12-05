// SPDX-License-Identifier: Apache-2.0
import {
  buildFederationFrame, canonicalize, elementSolid, elementsOfKind, federationAt, FederationError, federationMemberSelected,
  readFederationSnapshot, resolveGeometry, sha256HexOf,
  type BimElement, type FederationFrame, type FederationFrameMode, type FederationMilestone,
  type FederationModelInput, type FederationSource, type ModelState,
} from "@permitzip/bim-kernel";
import { aabbOfPoints, loftConvex, measurePair, p3, sharedCentre, unionAabb, type Aabb, type Convex, type P3 } from "./geometry/convex";
import { elementShape } from "./shapes";

type FrameRow = FederationFrame["rows"][number];
type Coverage = "native-solids" | "mesh-bounds" | "linked-bounds" | "reference-only" | "missing-source" | "missing-geometry" | "excluded";
interface Body {
  readonly box: Aabb;
  readonly solid: readonly Convex[] | null;
}
interface Evidence {
  readonly memberId: string;
  readonly sourceId: string;
  readonly discipline: string;
  readonly modelId: string;
  readonly modelRevision: number;
  readonly sourceSha256: string;
  readonly coordinateSetupId: string;
  readonly elementId: string;
  readonly elementVersion: number | null;
  readonly reviewState: FrameRow["member"]["state"];
  readonly reviewRef: string | null;
}
interface RowEvidence extends Evidence {
  readonly coverage: Coverage;
  readonly underlay?: { readonly levelId: string; readonly format: string; readonly ref: string; readonly page: number | null; readonly calibrated: boolean; readonly hidden: boolean };
}
export interface FederationInspectionOptions {
  readonly day: string;
  readonly mode: FederationFrameMode;
  readonly disciplines?: readonly string[];
  /** Geometric search distance in model millimetres, not a required clearance. */
  readonly searchMm: number;
  /** Opt in to exact geometry from pinned native snapshots even when the member has not been reviewed. */
  readonly linkedGeometry?: "bounds" | "pinned-solids";
}
export interface PreparedFederationInspection {
  readonly milestone: FederationMilestone;
  readonly frame: FederationFrame;
  readonly native: ReadonlyMap<string, { readonly row: RowEvidence; readonly body: Body | null }>;
}
type CandidateBase = { readonly id: string; readonly a: Evidence; readonly b: Evidence; readonly boundsLocatorMm: P3 };
type Candidate = CandidateBase & (
  | { readonly method: "native-solids"; readonly relation: "overlap"; readonly depthMm: number }
  | { readonly method: "native-solids"; readonly relation: "distance"; readonly gapMm: number }
  | { readonly method: "bounds-only"; readonly relation: "possible-proximity"; readonly boundsGapMm: number }
);

const EPS_MM = 0.001;
const MAX_ACTIVE = 240;
const MAX_RESULTS = 120;
const finite = (point: P3) => [point.x, point.y, point.z].every(Number.isFinite);
const near = (a: P3, b: P3) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.z - b.z)) <= 0.05;

function transform(piece: Convex, source: FederationSource): Convex {
  const a = source.registration.rotationDeg * Math.PI / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const [tx, ty, tz] = source.registration.translationMm;
  const axis = (p: P3) => p3(c * p.x - s * p.y, s * p.x + c * p.y, p.z);
  const point = (p: P3) => {const q = axis(p); return p3(q.x + tx, q.y + ty, q.z + tz);};
  return { points: piece.points.map(point), normals: piece.normals.map(axis), edges: piece.edges.map(axis) };
}

function nativeKind(model: ModelState, el: BimElement, wallsWithOpenings: ReadonlySet<string>): boolean {
  if (el.kind === "wall") return !el.bodyProfile && el.height > 0 && !wallsWithOpenings.has(el.id);
  if (el.kind !== "part" || el.host || el.planeId || el.mount || el.intakes || el.planned !== undefined ||
      model.elements[el.levelId]?.kind !== "level") return false;
  const type = model.elements[el.typeId];
  if (type?.kind !== "part_type" || type.definition.model) return false;
  const primitives = resolveGeometry(type.definition, el.values);
  return primitives.length === 1 && primitives[0]?.kind === "box";
}

/** Only promote a service envelope the native solid provider actually drew as a rectangular prism. */
function rectangularServiceSolid(model: ModelState, el: BimElement): readonly Convex[] | null {
  if (el.kind !== "run_segment" || el.domain !== "duct" || el.size.shape !== "rect" || el.flex || el.insulation ||
      Math.abs(el.start.z - el.end.z) > EPS_MM || model.elements[el.levelId]?.kind !== "level") return null;
  const body = elementSolid(model, el, 0);
  if (body?.mesh || body?.pieces.length !== 1) return null;
  const p = body.pieces[0]!;
  if (p.smooth || p.r0.length !== 4 || p.r1.length !== 4 || !p.r0.every(finite) || !p.r1.every(finite)) return null;
  // Straight service bodies may already be trimmed to a native fitting. Do not substitute their longer design axis.
  return [loftConvex(p.r0, p.r1)];
}

/** Prepare an immutable read from the same authorized native snapshots and meshes as coordination playback. */
export function prepareFederationInspection(milestone: FederationMilestone, input: FederationModelInput): PreparedFederationInspection {
  if (milestone.plan.members.length > 1500) throw new FederationError("Prepare at most 1,500 members in one coordination inspection.");
  const sources = new Map(milestone.plan.sources.map((row) => [row.id, row]));
  const models = new Map<string, ModelState>();
  const frame = buildFederationFrame(milestone, milestone.plan.reviewedOn, "coordination", {
    bytesFor: (source) => input.bytesFor(source),
    modelFrom: (bytes, source) => {
      const model = input.modelFrom(bytes, source);
      models.set(source.id, model);
      return model;
    },
  });
  const nodes = new Map(frame.scene.nodes.map((node) => [node.id, node]));
  const levelMaps = new Map<string, ReadonlyMap<string, number | null>>();
  const holes = new Map<string, ReadonlySet<string>>();
  const native = new Map<string, { row: RowEvidence; body: Body | null }>();
  for (const { member, geometry, nodeIds } of frame.rows) {
    const source = sources.get(member.sourceId)!;
    const model = models.get(source.id);
    const element = model?.elements[member.elementId];
    const evidence: Evidence = { memberId: member.id, sourceId: source.id, discipline: source.discipline,
      modelId: source.modelId, modelRevision: source.revision, elementId: member.elementId, elementVersion: element?.version ?? null,
      sourceSha256: source.contentSha256, coordinateSetupId: source.registration.coordinateSetupId,
      reviewState: member.state, reviewRef: member.reviewRef ?? null };
    const underlay = element?.kind === "drawing_underlay" ? { levelId: element.levelId, format: element.source.format, ref: element.source.ref,
      page: element.source.page ?? null, calibrated: element.calibration !== undefined, hidden: element.hidden === true } : undefined;
    let coverage: Coverage = geometry === "source-unavailable" ? "missing-source" : underlay ? "reference-only" : "missing-geometry";
    let box: Aabb | null = null;
    if (model && element && geometry === "included") {
      for (const nodeId of nodeIds) {
        const mesh = nodes.get(nodeId);
        if (!mesh || !mesh.positions.length) continue;
        const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < mesh.positions.length; i++) {
          const value = mesh.positions[i]!, axis = i % 3;
          min[axis] = Math.min(min[axis]!, value);
          max[axis] = Math.max(max[axis]!, value);
        }
        const next = { min: p3(min[0]!, min[1]!, min[2]!), max: p3(max[0]!, max[1]!, max[2]!) };
        box = box ? unionAabb(box, next) : next;
      }
    }
    let solid: readonly Convex[] | null = null;
    if (model && element && box && finite(box.min) && finite(box.max)) {
      coverage = member.state === "linked" ? "linked-bounds" : "mesh-bounds";
      try {
        if (!levelMaps.has(source.id)) {
          const map = new Map<string, number | null>();
          for (const level of elementsOfKind(model.elements, "level")) if (level.kind === "level") {
            map.set(level.name, map.has(level.name) ? null : level.elevationMm);
          }
          levelMaps.set(source.id, map);
          holes.set(source.id, new Set(elementsOfKind(model.elements, "opening").flatMap((element) => element.kind === "opening" ? [element.hostId] : [])));
        }
        let pieces = rectangularServiceSolid(model, element);
        if (!pieces && nativeKind(model, element, holes.get(source.id)!)) {
          const levels = levelMaps.get(source.id)!;
          const shape = elementShape(model.elements, element, (name) => levels.get(name) ?? null);
          pieces = shape && shape.layer === undefined ? shape.pieces() : null;
        }
        if (pieces?.length && pieces.every((piece) => piece.points.every(finite))) {
          const registered = pieces.map((piece) => transform(piece, source));
          const solidBox = aabbOfPoints(registered.flatMap((piece) => piece.points));
          // Both narrow-phase geometry and independently exported geometry must agree in the shared frame.
          if (near(box.min, solidBox.min) && near(box.max, solidBox.max)) { coverage = "native-solids"; solid = registered; }
        }
      } catch {
        // A shape provider that can't resolve never upgrades visible bounds to a solid.
      }
    }
    native.set(member.id, { row: { ...evidence, coverage, ...(underlay ? { underlay } : {}) },
      body: box && finite(box.min) && finite(box.max) ? { box, solid } : null });
  }
  return { milestone, frame, native };
}

const boxGap = (a: Aabb, b: Aabb) => Math.hypot(
  Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x), Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y),
  Math.max(0, a.min.z - b.max.z, b.min.z - a.max.z),
);

/** Bounded geometric review, with no global clearance result even when every selected pair was measured. */
export function inspectFederation(prepared: PreparedFederationInspection, options: FederationInspectionOptions) {
  if (!["coordination", "planned", "observed"].includes(options.mode) || !Number.isFinite(options.searchMm) ||
      options.searchMm < 0 || options.searchMm > 1000) throw new FederationError("Choose a playback mode and a search distance from 0 to 1,000 mm.");
  const linkedGeometry = options.linkedGeometry ?? "bounds";
  if (linkedGeometry !== "bounds" && linkedGeometry !== "pinned-solids") {
    throw new FederationError("Choose bounds or pinned-solids for linked geometry.");
  }
  const disciplines = options.disciplines === undefined ? null : new Set(options.disciplines);
  const known = new Set(prepared.frame.sources.map((source) => source.discipline));
  if (disciplines && [...disciplines].some((value) => !known.has(value))) throw new FederationError("Choose disciplines named in this milestone.");
  const rows = federationAt(prepared.milestone, options.day).map((timeline) => {
    const record = prepared.native.get(timeline.member.id)!;
    const used = federationMemberSelected(timeline, options.mode) && (disciplines === null || disciplines.has(record.row.discipline));
    const linkedBounds = linkedGeometry === "bounds" && record.row.reviewState === "linked" && record.body !== null;
    return { ...record, body: linkedBounds ? { box: record.body!.box, solid: null } : record.body,
      row: { ...record.row, planned: timeline.planned, observed: timeline.observed,
        observation: timeline.evidence, coverage: !used ? "excluded" as const : linkedBounds ? "linked-bounds" as const : record.row.coverage }, used };
  });
  const active = rows.filter((entry) => entry.used && entry.body !== null);
  if (active.length > MAX_ACTIVE) throw new FederationError("Inspect at most 240 visible bodies. Narrow the date or discipline selection.");
  const candidates: Candidate[] = [];
  let pairs = 0, narrow = 0, approximate = 0;
  for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) {
    const a = active[i]!, b = active[j]!;
    if (a.row.sourceId === b.row.sourceId) continue;
    pairs++;
    const ap = a.body!, bp = b.body!;
    const gap = boxGap(ap.box, bp.box);
    if (gap > options.searchMm + EPS_MM) continue;
    const base: CandidateBase = { id: sha256HexOf(canonicalize([prepared.frame.milestoneSha256, options.day, options.mode, a.row.memberId, b.row.memberId])),
      a: a.row, b: b.row, boundsLocatorMm: sharedCentre(ap.box, bp.box) };
    if (ap.solid && bp.solid) {
      narrow++;
      const measure = measurePair(ap.solid, bp.solid, options.searchMm + EPS_MM);
      if (measure.kind === "overlap") candidates.push({ ...base, method: "native-solids", relation: "overlap", depthMm: measure.depthMm });
      else if (measure.gapMm <= options.searchMm + EPS_MM) candidates.push({ ...base, method: "native-solids", relation: "distance", gapMm: measure.gapMm });
    } else {
      approximate++;
      candidates.push({ ...base, method: "bounds-only", relation: "possible-proximity", boundsGapMm: gap });
    }
  }
  const rank = (v: Candidate) => v.relation === "overlap" ? 0 : v.relation === "distance" ? 1 : 2;
  candidates.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
  const coverage = rows.map((entry) => entry.row);
  return { schema: "federation-inspection/v1" as const, milestoneSha256: prepared.frame.milestoneSha256, frameId: prepared.frame.frameId,
    previousMilestoneSha256: prepared.milestone.previousSha256, sources: prepared.frame.sources,
    day: options.day, mode: options.mode, searchMm: options.searchMm, linkedGeometry,
    state: "candidates_only" as const, clearanceEstablished: false as const,
    coverage, counts: { pairs, narrow, approximate, candidates: candidates.length, omittedCandidates: Math.max(0, candidates.length - MAX_RESULTS),
      missing: coverage.filter((row) => row.coverage === "missing-source" || row.coverage === "missing-geometry" || row.coverage === "reference-only").length,
      approximateBodies: coverage.filter((row) => row.coverage === "mesh-bounds" || row.coverage === "linked-bounds").length,
      excluded: coverage.filter((row) => row.coverage === "excluded").length }, candidates: candidates.slice(0, MAX_RESULTS) };
}

export function inspectFederationSnapshotTexts(milestone: FederationMilestone,
  snapshots: readonly { readonly sourceId: string; readonly nativeJson: string }[], options: FederationInspectionOptions) {
  const known = new Set(milestone.plan.sources.map((source) => source.id));
  const bytes = new Map<string, Uint8Array>();
  let total = 0;
  for (const { sourceId, nativeJson } of snapshots) {
    if (!known.has(sourceId) || bytes.has(sourceId)) throw new FederationError("Supply each selected milestone's source snapshot only once.");
    const pinned = new TextEncoder().encode(nativeJson);
    total += pinned.length;
    if (total > 16 * 1024 * 1024) throw new FederationError("Inspect at most 16 MiB of local snapshots through the script kit.");
    bytes.set(sourceId, pinned);
  }
  return inspectFederation(prepareFederationInspection(milestone, { bytesFor: (source) => bytes.get(source.id), modelFrom: readFederationSnapshot }), options);
}
