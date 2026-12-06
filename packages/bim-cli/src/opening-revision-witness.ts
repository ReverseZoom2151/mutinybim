import { createHash } from "node:crypto";
import { canonicalBytes, hostVoidsOf, measureElement, openingPosition, parseDigest, payloadDigest,
  resolveUnderlayFrame, underlayPointToModel3d, voidAreaM2, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { openingReviewSchedule } from "@permitzip/bim-script";
import { DrawingArchiveError } from "./drawing-archive";
import { parseModelFile } from "./model-file";

const MAX_MANIFEST_BYTES = 16_384;
const MAX_MODEL_BYTES = 64 * 1024 * 1024;
const MATCH_MM = 0.01;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;
const HANDLE = /^[1-9A-F][0-9A-F]{0,12}$/u;

type Pair = {
  readonly format: "mutiny-dxf-opening-revision/v1";
  readonly openingId: string;
  readonly reviewId: string;
  readonly seriesId: string;
  readonly modelId: string;
  readonly retainedDigest: string;
  readonly currentDigest: string;
  readonly markerHandle: string;
  readonly retainedUnderlayId: string;
  readonly currentUnderlayId: string;
};

function matchesPin(bytes: Uint8Array, value: string): boolean {
  const pin = parseDigest(value);
  const length = pin?.alg === "sha256" ? 64 : pin?.alg === "sha384" ? 96 : pin?.alg === "sha512" ? 128 : 0;
  return !!pin && pin.hex.length === length && value === pin.alg + ":" + pin.hex
    && createHash(pin.alg).update(bytes).digest("hex") === pin.hex;
}

function readPair(bytes: Uint8Array): Pair {
  try {
    if (!bytes.length || bytes.length > MAX_MANIFEST_BYTES) throw new Error();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    // All v1 field names and values are plain ASCII. Refuse escaped or repeated fields rather than letting JSON pick one.
    if (text.includes("\\")) throw new Error();
    const row: unknown = JSON.parse(text);
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error();
    const p = row as Record<string, unknown>;
    const keys = ["openingId", "reviewId", "seriesId", "modelId", "retainedDigest", "currentDigest", "retainedUnderlayId", "currentUnderlayId"];
    const supplied = [...text.matchAll(/"([A-Za-z]+)"\s*:/gu)].map((match) => match[1]);
    if (supplied.length !== keys.length + 2 || new Set(supplied).size !== supplied.length
      || Object.keys(p).length !== keys.length + 2 || p.format !== "mutiny-dxf-opening-revision/v1"
      || keys.some((key) => typeof p[key] !== "string" || !ID.test(p[key] as string))
      || typeof p.markerHandle !== "string" || !HANDLE.test(p.markerHandle) || p.retainedUnderlayId === p.currentUnderlayId) throw new Error();
    return p as Pair;
  } catch {
    throw new DrawingArchiveError("Select a supported, bounded DXF opening pair manifest with one exact marker handle.");
  }
}

interface SavedInput {
  readonly modelPath: string;
  readonly modelBytes: Uint8Array;
  readonly dxf: Uint8Array;
}

function saved(input: SavedInput) {
  if (!input.modelBytes.length || input.modelBytes.length > MAX_MODEL_BYTES) throw new DrawingArchiveError("Choose a saved model snapshot under 64 MiB.");
  return parseModelFile(new TextDecoder().decode(input.modelBytes), input.modelPath);
}

function drawing(model: ModelState, id: string, levelId: string, bytes: Uint8Array) {
  const row = model.elements[id];
  const level = model.elements[levelId];
  if (row?.kind !== "drawing_underlay" || row.levelId !== levelId || (row.placement && (row.placement.kind !== "level" || row.placement.levelId !== levelId))
    || row.source?.format !== "dxf" || !row.vectors?.cadUnit || !row.calibration || level?.kind !== "level" || !bytes.length
    || typeof row.source.sourceFileDigest !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(row.source.sourceFileDigest)
    || bytes.length > 8 * 1024 * 1024 || payloadDigest(bytes) !== row.source.sourceFileDigest) return null;
  const frame = resolveUnderlayFrame(model.elements, row);
  if (!frame || frame.orientation !== "horizontal" || Math.abs(frame.origin.z - level.elevationMm) > MATCH_MM) return null;
  return { frame, calibration: row.calibration, unit: row.vectors.cadUnit, digest: row.source.sourceFileDigest };
}

type NamedRow = {
  readonly elementId: string;
  readonly measure: string;
  readonly name: string;
  readonly value: number;
  readonly unit: string;
};

function nativeWitness(model: ModelState, openingId: string, hostId: string) {
  const opening = model.elements[openingId];
  const host = model.elements[hostId];
  if (opening?.kind !== "opening" || host?.kind !== "wall" || opening.hostId !== host.id) return null;
  const cut = hostVoidsOf(model.elements, hostId).find((v) => v.elementId === opening.id);
  if (!cut || !(voidAreaM2(cut) > 0)) return null;
  const om = measureElement(model.elements, opening), wm = measureElement(model.elements, host);
  // A rule-wide read alone is insufficient to say which individual quantity uses an opening.
  if (om?.rule.id !== "kernel.opening" || wm?.rule.id !== "kernel.wall" || !wm.reads.includes(opening.id)) return null;
  const rows: NamedRow[] = [];
  for (const [result, keys] of [[om, ["qto.area"]], [wm, ["qto.area_net", "qto.volume"]]] as const) {
    for (const key of keys) {
      const measure = result.rule.measures.find((def) => def.key === key);
      const value = result.values[key];
      if (!measure || value === undefined) return null;
      rows.push({ elementId: result.elementId, measure: key, name: measure.label ?? key, value, unit: measure.unit });
    }
  }
  // Other cuts can affect the same host's numbers; no unchanged scope claim if any was edited or replaced.
  const cuts = hostVoidsOf(model.elements, hostId).map((v) => ({ id: v.elementId, version: model.elements[v.elementId]?.version, profile: v.profile }));
  const edge = [openingPosition(host, opening.offset - opening.width / 2), openingPosition(host, opening.offset + opening.width / 2)] as const;
  return { rows, cuts, edge };
}

function sameXY(a: Vec2, b: Vec2): boolean { return Math.hypot(a.x - b.x, a.y - b.y) <= MATCH_MM; }
function equivalent(a: readonly [Vec2, Vec2], b: readonly [Vec2, Vec2]): boolean {
  return (sameXY(a[0], b[0]) && sameXY(a[1], b[1])) || (sameXY(a[0], b[1]) && sameXY(a[1], b[0]));
}
const digest = (data: Uint8Array): string => "sha384:" + createHash("sha384").update(data).digest("hex");

/** Read accepted source identity and named native dependencies, never edit an opening or recompute a drawing's totals. */
export async function reviewArchivedOpeningRevision(retained: SavedInput, current: SavedInput, manifest: Uint8Array) {
  const pair = readPair(manifest);
  const before = saved(retained), after = saved(current);
  const reportBase = { format: "mutiny-dxf-opening-revision-witness/v1", modelId: before.modelId,
    retainedRevision: before.revision, currentRevision: after.revision, reviewId: pair.reviewId, openingId: pair.openingId,
    seriesId: pair.seriesId, modelChanged: false, quantityValuesChanged: false };
  const unverified = (reason: string) => ({ ...reportBase, status: "unverified" as const, reason, quantityRows: [] });
  if (before.modelId !== pair.modelId || before.modelId !== after.modelId || before.revision >= after.revision) return unverified("snapshots_are_not_ordered_for_one_model");
  const select = (model: ModelState) => openingReviewSchedule(model, [pair.retainedUnderlayId]).accepted.find((r) =>
    r.reviewId === pair.reviewId && r.openingId === pair.openingId && r.drawingId === pair.retainedUnderlayId);
  const accepted = select(before);
  if (!accepted?.sourcePairDigest || !matchesPin(manifest, accepted.sourcePairDigest)) return unverified("no_exact_accepted_source_pair");
  const stillAccepted = select(after);
  if (!stillAccepted || stillAccepted.sourcePairDigest !== accepted.sourcePairDigest
    || stillAccepted.hostId !== accepted.hostId || stillAccepted.levelId !== accepted.levelId) return unverified("review_scope_changed");
  const a = drawing(before, pair.retainedUnderlayId, accepted.levelId, retained.dxf);
  const b = drawing(after, pair.currentUnderlayId, accepted.levelId, current.dxf);
  if (!a || !b || !matchesPin(retained.dxf, pair.retainedDigest) || !matchesPin(current.dxf, pair.currentDigest)) return unverified("original_drawing_bytes_or_placement_unverified");
  if (!Buffer.from(canonicalBytes({ frame: a.frame, calibration: a.calibration, unit: a.unit }))
    .equals(canonicalBytes({ frame: b.frame, calibration: b.calibration, unit: b.unit }))) return unverified("drawing_frame_changed");
  const { inspectCadOpeningMarker } = await import("@permitzip/bim-cad");
  const markerA = inspectCadOpeningMarker(retained.dxf, pair.markerHandle);
  const markerB = inspectCadOpeningMarker(current.dxf, pair.markerHandle);
  if (markerA.state !== "found" || markerB.state !== "found") {
    return unverified(markerA.state === "ambiguous" || markerB.state === "ambiguous" ? "ambiguous_marker_handle" : "marker_not_proved");
  }
  if (markerA.layer !== markerB.layer || markerA.unit !== a.unit || markerB.unit !== b.unit) return unverified("marker_scope_changed");
  const old = nativeWitness(before, accepted.openingId, accepted.hostId);
  const next = nativeWitness(after, accepted.openingId, accepted.hostId);
  if (!old || !next || !Buffer.from(canonicalBytes(old)).equals(canonicalBytes(next))) return unverified("native_quantity_scope_changed");
  const world = (marker: typeof markerA, basis: typeof a) =>
    [underlayPointToModel3d(basis.frame, basis.calibration, marker.start), underlayPointToModel3d(basis.frame, basis.calibration, marker.end)] as const;
  const oldMarker = world(markerA, a), newMarker = world(markerB, b);
  if (!equivalent(oldMarker, old.edge)) return unverified("retained_marker_does_not_match_exact_accepted_opening");
  const report = { ...reportBase, status: equivalent(oldMarker, newMarker) ? "same_marker" as const : "marker_changed" as const,
    sourcePairDigest: accepted.sourcePairDigest, retainedOriginal: a.digest, currentOriginal: b.digest,
    retainedSnapshot: digest(retained.modelBytes), currentSnapshot: digest(current.modelBytes), markerHandle: pair.markerHandle,
    oldMarker, newMarker, quantityRows: next.rows };
  return { ...report, digest: digest(canonicalBytes(report)) };
}
