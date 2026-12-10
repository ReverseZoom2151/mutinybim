// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { CAD_UNIT_MM, canonicalBytes, hostLineOf, hostVoidsOf, lockOf, lockRefusal, OPENING_SILL_KEY, openingPosition,
  payloadDigest, resolveUnderlayFrame, roundVec, underlayPointToModel3d, wallBodyProfile, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { runScriptThroughCoreTools } from "@permitzip/bim-mcp/examples";
import type { MutinyIo } from "./cli";
import { DrawingArchiveError } from "./drawing-archive";
import { modelFileText, parseModelFile } from "./model-file";

const MAX_DRAWING_BYTES = 8 * 1024 * 1024;
const MAX_MODEL_BYTES = 64 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 16_384;
// Numerical agreement only: a displaced or skewed LINE is not snapped to the wall.
const FIT_MM = 0.01;
const id = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u;
const handle = /^[1-9A-F][0-9A-F]{0,12}$/u;
const hash = (bytes: Uint8Array) => "sha384:" + createHash("sha384").update(bytes).digest("hex");
const equal = (a: unknown, b: unknown) => Buffer.from(canonicalBytes(a)).equals(canonicalBytes(b));

type Mapping = { readonly layer: string; readonly treatment: "opening" | "linked_only" };

interface Selection {
  readonly format: "mutiny-native-dxf-hosted-opening/v1";
  readonly underlayId: string;
  readonly wallId: string;
  readonly levelId: string;
  readonly openingId: string;
  readonly markerHandle: string;
  readonly heightMm: number;
  readonly sillMm: number;
  readonly layerMap: readonly Mapping[];
}

function exactFields(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length
    && keys.every((key) => Object.hasOwn(value, key));
}

function selection(bytes: Uint8Array): Selection {
  try {
    if (!bytes.length || bytes.length > MAX_MANIFEST_BYTES) throw new Error();
    const raw: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const ids = ["underlayId", "wallId", "levelId", "openingId"];
    if (!exactFields(raw, ["format", ...ids, "markerHandle", "heightMm", "sillMm", "layerMap"])
      || raw.format !== "mutiny-native-dxf-hosted-opening/v1"
      || ids.some((key) => typeof raw[key] !== "string" || !id.test(raw[key] as string))
      || typeof raw.markerHandle !== "string" || !handle.test(raw.markerHandle)
      || typeof raw.heightMm !== "number" || !Number.isFinite(raw.heightMm) || raw.heightMm <= 0 || raw.heightMm > 10_000
      || typeof raw.sillMm !== "number" || !Number.isFinite(raw.sillMm) || raw.sillMm < 0 || raw.sillMm > 10_000
      || !Array.isArray(raw.layerMap) || !raw.layerMap.length || raw.layerMap.length > 32
      || !raw.layerMap.every((mapping: unknown) => exactFields(mapping, ["layer", "treatment"]) && typeof mapping.layer === "string"
        && mapping.layer.length > 0 && mapping.layer.length <= 160 && mapping.layer === mapping.layer.trim() && !/\p{Cc}/u.test(mapping.layer)
        && (mapping.treatment === "opening" || mapping.treatment === "linked_only"))) throw new Error();
    return raw as unknown as Selection;
  } catch {
    throw new DrawingArchiveError("Use a bounded opening manifest with an exact marker handle, wall, level, height, sill and layer map.");
  }
}

interface Input {
  readonly modelPath: string;
  readonly modelBytes: Uint8Array;
  readonly drawingBytes: Uint8Array;
  readonly selectionBytes: Uint8Array;
}

function field(model: ModelState, id: string) { return Object.hasOwn(model.elements, id) ? model.elements[id] : undefined; }
const close = (a: number, b: number) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= FIT_MM;
const versioned = (row: { readonly version: number }) => Number.isSafeInteger(row.version) && row.version >= 0;

/** Review a single exact planar marker and route its one possible native cut through normal preview/approval. */
export async function reviewDrawingHostedOpening(input: Input, io: Pick<MutinyIo, "repoRoot" | "writeNewFile">,
  approval?: { readonly digest: string; readonly destination: string }) {
  const wanted = selection(input.selectionBytes);
  if (!input.modelBytes.length || input.modelBytes.length > MAX_MODEL_BYTES) throw new DrawingArchiveError("Choose a saved model snapshot under 64 MiB.");
  const model = parseModelFile(new TextDecoder().decode(input.modelBytes), input.modelPath);
  const underlay = field(model, wanted.underlayId), host = field(model, wanted.wallId), level = field(model, wanted.levelId);
  const receipt = { format: "mutiny-native-dxf-hosted-opening-review/v1" as const, modelId: model.modelId, revision: model.revision,
    modelDigest: hash(input.modelBytes), selectionDigest: hash(input.selectionBytes),
    underlayId: wanted.underlayId, wallId: wanted.wallId, levelId: wanted.levelId, markerHandle: wanted.markerHandle, openingId: wanted.openingId };
  const linked = (reason: string, detail?: string) => ({ ...receipt, status: "left_linked" as const, reason, ...(detail ? { detail } : {}), modelChanged: false });
  if (!Number.isSafeInteger(model.revision + 1)) return linked("unverified_model_revision");
  if (underlay?.kind !== "drawing_underlay" || underlay.source?.format !== "dxf") return linked("unsupported_source_format");
  if (!input.drawingBytes.length || input.drawingBytes.length > MAX_DRAWING_BYTES
    || underlay.source.sourceFileDigest !== payloadDigest(input.drawingBytes)) return linked("original_drawing_bytes_do_not_match");
  if (underlay.hidden || !underlay.calibration || !underlay.vectors?.cadUnit || underlay.levelId !== wanted.levelId || level?.kind !== "level"
    || !versioned(underlay) || !versioned(level)
    || (underlay.placement && (underlay.placement.kind !== "level" || underlay.placement.levelId !== wanted.levelId))) {
    return linked("unverified_level_datum");
  }
  const frame = resolveUnderlayFrame(model.elements, underlay);
  if (!frame || frame.orientation !== "horizontal" || !close(frame.origin.z, level.elevationMm)) return linked("unverified_level_datum");
  if (host?.kind !== "wall" || host.placement?.kind !== "line" || host.placement.levelId !== wanted.levelId || !versioned(host) || wallBodyProfile(host)) {
    return linked("unsupported_wall_host_or_datum");
  }
  if (lockOf(host) || lockRefusal(model, { ...model.elements, [host.id]: { ...host } }, [host.id])) return linked("wall_host_is_locked");
  if (field(model, wanted.openingId)) return linked("opening_id_already_exists");
  const { inspectCadOpeningMarker } = await import("@permitzip/bim-cad");
  const marker = inspectCadOpeningMarker(input.drawingBytes, wanted.markerHandle);
  if (marker.state !== "found") return linked(marker.state === "ambiguous" ? "ambiguous_marker_handle" : "unsupported_or_missing_marker");
  if (marker.unit !== underlay.vectors.cadUnit || Math.abs(underlay.calibration.mmPerUnit - CAD_UNIT_MM[marker.unit]) > 1e-8) {
    return linked("original_units_and_saved_calibration_disagree");
  }
  const rules = wanted.layerMap.filter((entry) => entry.layer.toLowerCase() === marker.layer.toLowerCase());
  if (rules.length > 1) return linked("conflicting_layer_interpretations");
  if (rules[0]?.layer !== marker.layer || rules[0].treatment !== "opening" || underlay.hiddenLayers?.includes(marker.layer)) {
    return linked("marker_layer_was_not_selected_for_an_opening");
  }
  const axis = hostLineOf(host, model.elements);
  if (!axis || wanted.sillMm + wanted.heightMm > host.height || !Number.isFinite(host.height)) return linked("opening_does_not_fit_selected_wall");
  const dx = axis.end.x - axis.start.x, dy = axis.end.y - axis.start.y, length = Math.hypot(dx, dy);
  if (!(length > FIT_MM) || !Number.isFinite(length)) return linked("unsupported_wall_host_or_datum");
  const unit = { x: dx / length, y: dy / length };
  const endpoints = [marker.start, marker.end].map((p) => underlayPointToModel3d(frame, underlay.calibration!, p));
  const relative = endpoints.map((p) => ({ ...p, x: p.x - axis.start.x, y: p.y - axis.start.y }));
  if (relative.some((p) => !close(p.z, level.elevationMm) || !close(p.x * unit.y - p.y * unit.x, 0))) return linked("marker_is_not_on_selected_wall_at_datum");
  const stations = relative.map((p) => p.x * unit.x + p.y * unit.y).sort((a, b) => a - b);
  const start = stations[0]!, end = stations[1]!;
  if (!(start >= 0 && end <= length && end - start > FIT_MM)) return linked("opening_does_not_fit_selected_wall");
  const offsetMm = (start + end) / 2, widthMm = end - start;
  const centre = roundVec(openingPosition(host, offsetMm));
  const scope = { ...receipt, underlayVersion: underlay.version, wallVersion: host.version, levelVersion: level.version,
    originalDigest: underlay.source.sourceFileDigest, exactDrawingDigest: hash(input.drawingBytes), markerLayer: marker.layer,
    sourceUnit: marker.unit, datumElevationMm: level.elevationMm, endpoints,
    opening: { type: "unfilled_wall_opening", offsetMm, widthMm, heightMm: wanted.heightMm, sillMm: wanted.sillMm, centre } };
  const planDigest = hash(canonicalBytes(scope));
  if (approval && approval.digest !== planDigest) return linked("approval_does_not_match_exact_plan");
  if (approval && !io.writeNewFile) return linked("new_file_destination_is_unavailable");

  const command = { type: "create_hosted", kind: "opening", openingType: "opening", elementId: wanted.openingId, hostId: host.id,
    s: offsetMm, side: 1, size: { widthMm, heightMm: wanted.heightMm }, values: { [OPENING_SILL_KEY]: wanted.sillMm } };
  const expected = { hostId: host.id, offset: offsetMm, width: widthMm, height: wanted.heightMm, position: centre, sill: wanted.sillMm };
  const source = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { kinds: ["opening", "wall"], levels: true }, parameters: {}, run(ctx) {
  ctx.label("Create one unfilled wall opening from the reviewed DXF marker");
  ctx.edit(${JSON.stringify(command)});
  const opening = ctx.model.get(${JSON.stringify(wanted.openingId)});
  const expected = ${JSON.stringify(expected)};
  if (opening.kind !== "opening" || opening.openingType !== "opening" || opening.hostId !== expected.hostId || opening.offset !== expected.offset ||
      opening.width !== expected.width || opening.height !== expected.height || opening.position.x !== expected.position.x ||
      opening.position.y !== expected.position.y || opening.values?.[${JSON.stringify(OPENING_SILL_KEY)}] !== expected.sill) {
    throw new Error("The kernel did not create exactly the reviewed opening.");
  }
} });`;
  const result = await runScriptThroughCoreTools(model, source, { repoRoot: io.repoRoot, apply: approval !== undefined });
  if (!result.ok || result.preview?.status !== "previewed") return linked("native_opening_refused", String(result.preview?.message ?? result.applied?.message ?? "The model rejected the one-opening preview."));
  const changes = result.preview.changes;
  if (!changes || !equal(changes, { creates: 1, edits: 0, deletes: 0 })) return linked("native_changes_exceed_reviewed_opening");
  if (!approval) return { ...scope, status: "previewed" as const, planDigest, changes, modelChanged: false };
  const next = result.model, opening = next.elements[wanted.openingId];
  const previous = Object.entries(model.elements).sort(), retained = Object.entries(next.elements).filter(([id]) => id !== wanted.openingId).sort();
  const { revision: _oldRevision, elements: _oldElements, ...oldRest } = model;
  const { revision: _nextRevision, elements: _nextElements, ...nextRest } = next;
  const cut = hostVoidsOf(next.elements, host.id).find((row) => row.elementId === wanted.openingId);
  const p = cut?.profile;
  const samePoint = (row: Vec2 | undefined, x: number, y: number) => !!row && close(row.x, x) && close(row.y, y);
  if (opening?.kind !== "opening" || opening.hostId !== host.id || cut?.role !== "open" || p?.length !== 4
    || !samePoint(p[0], start, wanted.sillMm) || !samePoint(p[1], end, wanted.sillMm)
    || !samePoint(p[2], end, wanted.sillMm + wanted.heightMm) || !samePoint(p[3], start, wanted.sillMm + wanted.heightMm)
    || next.revision !== model.revision + 1 || !equal(oldRest, nextRest) || !equal(previous, retained)) {
    return linked("native_changes_exceed_reviewed_opening");
  }
  if (!await io.writeNewFile!(approval.destination, new TextEncoder().encode(modelFileText(next)))) return linked("destination_exists_no_file_replaced");
  return { ...scope, status: "saved_new_model" as const, planDigest, changes, destination: approval.destination,
    inputModelChanged: false, savedRevision: next.revision };
}
