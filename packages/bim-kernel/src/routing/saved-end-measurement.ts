// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import type { ModelState } from "../types";
import { measureRunEnds, resolveRunEndAnchor, type RunEndAnchor, type RunEndMeasurement } from "./end-measurement";

const id = z.string().min(1).max(200).refine((value) => value === value.trim());
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const boundEnd = z.strictObject({ elementId: id, end: z.enum(["start", "end"]), geometry: digest });
const body = z.strictObject({ format: z.literal("mutiny.run-end-measurement.v1"),
  modelId: id, revision: z.number().safe().int().nonnegative(), first: boundEnd, second: boundEnd });
const receipt = body.extend({ digest });
export type SavedRunEndMeasurement = z.infer<typeof receipt>;
export const RUN_END_MEASUREMENT_MAX_BYTES = 4096;
const hash = (value: unknown) => `sha256:${sha256HexOf(canonicalJson(value))}`;

function bind(model: ModelState, anchor: RunEndAnchor) {
  const end = resolveRunEndAnchor(model.elements, anchor);
  const run = model.elements[anchor.elementId];
  if (end.kind !== "point" || run?.kind !== "run_segment") return null;
  return { elementId: anchor.elementId, end: anchor.end,
    geometry: hash({ level: run.levelId, version: run.version, flexible: run.flex !== undefined, worldMm: end.worldMm, start: run.start, end: run.end }) };
}

/** A local evidence file. It is not a native edit, permission grant, or signature. */
export function saveRunEndMeasurement(model: ModelState, first: RunEndAnchor, second: RunEndAnchor): string | null {
  const a = bind(model, first), b = bind(model, second);
  if (!a || !b || measureRunEnds(model.elements, first, second).kind !== "measured") return null;
  const parsed = body.safeParse({ format: "mutiny.run-end-measurement.v1", modelId: model.modelId, revision: model.revision, first: a, second: b });
  return parsed.success ? canonicalJson({ ...parsed.data, digest: hash(parsed.data) }) + "\n" : null;
}

export function readSavedRunEndMeasurement(text: string): SavedRunEndMeasurement | null {
  if (typeof text !== "string" || text.length > RUN_END_MEASUREMENT_MAX_BYTES || new TextEncoder().encode(text).byteLength > RUN_END_MEASUREMENT_MAX_BYTES) return null;
  try {
    const parsed = receipt.safeParse(JSON.parse(text));
    if (!parsed.success) return null;
    const { digest: stated, ...input } = parsed.data;
    return hash(input) === stated ? parsed.data : null;
  } catch { return null; }
}

export function reopenSavedRunEndMeasurement(model: ModelState, saved: SavedRunEndMeasurement):
  { readonly kind: "reopened"; readonly measurement: Extract<RunEndMeasurement, { kind: "measured" }> } |
  { readonly kind: "unavailable"; readonly reason: "wrong_model" | "stale_revision" | "anchor_unavailable" | "anchor_changed" } {
  if (model.modelId !== saved.modelId) return { kind: "unavailable", reason: "wrong_model" };
  const a = bind(model, saved.first), b = bind(model, saved.second);
  if (!a || !b) return { kind: "unavailable", reason: "anchor_unavailable" };
  if (model.revision !== saved.revision) return { kind: "unavailable", reason: "stale_revision" };
  if (a.geometry !== saved.first.geometry || b.geometry !== saved.second.geometry) return { kind: "unavailable", reason: "anchor_changed" };
  const measurement = measureRunEnds(model.elements, saved.first, saved.second);
  return measurement.kind === "measured" ? { kind: "reopened", measurement } : { kind: "unavailable", reason: "anchor_unavailable" };
}
