// SPDX-License-Identifier: Apache-2.0
import { qty, type Quantity } from "@permitzip/bim-units";
import { z } from "zod";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import { measureRunEnds, type RunEndMeasurement } from "../routing/end-measurement";
import { elementLevel } from "../surfaces/faces";
import type { ModelState } from "../types";
import { dimensionLabels, dimensionPoints, dimensionValues } from "./annotations";

const id = z.string().min(1).max(200).refine((value) => value === value.trim());
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const receiptBody = z.strictObject({ format: z.literal("mutiny.saved-plan-dimension.v1"), modelId: id,
  revision: z.number().safe().int().nonnegative(), viewId: id, dimensionId: id, drawing: digest, anchors: digest });
const receiptSchema = receiptBody.extend({ digest });
const hash = (value: unknown) => `sha256:${sha256HexOf(canonicalJson(value))}`;
const MAX_BYTES = 4096;
type Unavailable = { readonly kind: "unavailable"; readonly reason: "wrong_model" | "stale_revision" | "drawing_changed" | "anchor_changed" |
  "dimension_unavailable" | "unsupported_dimension" | "anchor_unavailable" | "invalid_receipt" };
export type SavedPlanDimensionRead = Unavailable | { readonly kind: "measured"; readonly viewId: string; readonly dimensionId: string;
  readonly projected: { readonly kind: "length"; readonly value: Quantity<"length"> } | { readonly kind: "angle"; readonly value: Quantity<"angle"> }; readonly dimensionLabel: string; readonly labelKind: "formatted_measure" | "authored_override";
  readonly runMeasurement: Extract<RunEndMeasurement, { kind: "measured" }> | null };

/** Resolve only native numbered plan endpoints. Stored paper points are not a fallback for incomplete evidence. */
function bind(model: ModelState, dimensionId: string) {
  const item = model.elements[dimensionId];
  if (item?.kind !== "drawing_item" || item.deleted || item.shape !== "dimension") return { kind: "unavailable", reason: "dimension_unavailable" } as const;
  const view = model.elements[item.ownerId], spec = item.dim;
  if (view?.kind !== "view" || view.deleted || view.viewType !== "floor_plan" || !spec || spec.chain ||
      (spec.kind !== "linear" && spec.kind !== "aligned" && spec.kind !== "angular")) return { kind: "unavailable", reason: "unsupported_dimension" } as const;
  const levelKey = view.props?.level;
  if (!levelKey) return { kind: "unavailable", reason: "anchor_unavailable" } as const;
  const matching = Object.values(model.elements).filter((el) => el.kind === "level" &&
    !("deleted" in el && el.deleted) && (el.id === levelKey || el.name === levelKey));
  const level = matching.length === 1 ? matching[0] : undefined;
  if (level?.kind !== "level" || ("deleted" in level && level.deleted) || !Number.isFinite(level.elevationMm)) return { kind: "unavailable", reason: "anchor_unavailable" } as const;
  const n = spec.kind === "angular" ? 3 : 2;
  const refs = spec.refs;
  if (!refs || refs.length !== n || item.points.length !== n || !refs.every((r) => r && r.index === undefined && (r.anchor === "start" || r.anchor === "end"))) {
    return { kind: "unavailable", reason: "unsupported_dimension" } as const;
  }
  const ends = refs.map((r) => ({ elementId: r!.elementId, end: r!.anchor as "start" | "end" }));
  if (new Set(ends.map(({ elementId, end }) => JSON.stringify([elementId, end]))).size !== n) return { kind: "unavailable", reason: "unsupported_dimension" } as const;
  const hosts = ends.map(({ elementId }) => model.elements[elementId]);
  if (!hosts.every((el) => el && (el.kind === "grid" || (el.kind === "run_segment" && !el.flex)) &&
      !("deleted" in el && el.deleted) && elementLevel(model.elements, el)?.id === level.id)) {
    return { kind: "unavailable", reason: "anchor_unavailable" } as const;
  }
  const resolved = dimensionPoints(model, view, item);
  if (resolved.orphaned.length || !resolved.points.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y))) {
    return { kind: "unavailable", reason: "anchor_unavailable" } as const;
  }
  const [a, ...rays] = resolved.points;
  if (!a || rays.some((p) => Math.hypot(p.x - a.x, p.y - a.y) <= 1e-6)) return { kind: "unavailable", reason: "anchor_unavailable" } as const;
  const [value] = dimensionValues(model, view, item);
  const [label] = dimensionLabels(model, view, item);
  if (value === undefined || !Number.isFinite(value) || label === undefined) return { kind: "unavailable", reason: "anchor_unavailable" } as const;
  const measured = n === 2 && hosts.every((el) => el?.kind === "run_segment") ? measureRunEnds(model.elements, ends[0]!, ends[1]!) : null;
  return { kind: "bound", drawing: hash({ item, view }), anchors: hash({ hosts, level, points: resolved.points }), result: {
    kind: "measured", viewId: view.id, dimensionId,
    projected: spec.kind === "angular" ? { kind: "angle" as const, value: qty("angle", value, "deg") } : { kind: "length" as const, value: qty("length", value, "mm") },
    dimensionLabel: label,
    labelKind: spec.textOverride === undefined ? "formatted_measure" : "authored_override",
    runMeasurement: measured?.kind === "measured" ? measured : null,
  } } as const;
}

/** Read only evidence for an existing saved plan annotation; no drawing or permission is created. */
export function savePlanDimension(model: ModelState, dimensionId: string): { readonly kind: "saved"; readonly receipt: string } | Unavailable {
  const bound = bind(model, dimensionId);
  if (bound.kind !== "bound") return bound;
  const body = receiptBody.safeParse({ format: "mutiny.saved-plan-dimension.v1", modelId: model.modelId, revision: model.revision,
    viewId: bound.result.viewId, dimensionId, drawing: bound.drawing, anchors: bound.anchors });
  if (!body.success) return { kind: "unavailable", reason: "invalid_receipt" };
  return { kind: "saved", receipt: canonicalJson({ ...body.data, digest: hash(body.data) }) + "\n" };
}

export function reopenPlanDimension(model: ModelState, text: string): SavedPlanDimensionRead {
  if (typeof text !== "string" || text.length > MAX_BYTES || new TextEncoder().encode(text).byteLength > MAX_BYTES) return { kind: "unavailable", reason: "invalid_receipt" };
  try {
    const parsed = receiptSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return { kind: "unavailable", reason: "invalid_receipt" };
    const { digest: stated, ...saved } = parsed.data;
    if (stated !== hash(saved)) return { kind: "unavailable", reason: "invalid_receipt" };
    if (model.modelId !== saved.modelId) return { kind: "unavailable", reason: "wrong_model" };
    const bound = bind(model, saved.dimensionId);
    if (bound.kind !== "bound") return bound;
    if (bound.drawing !== saved.drawing || bound.result.viewId !== saved.viewId) return { kind: "unavailable", reason: "drawing_changed" };
    if (bound.anchors !== saved.anchors) return { kind: "unavailable", reason: "anchor_changed" };
    if (model.revision !== saved.revision) return { kind: "unavailable", reason: "stale_revision" };
    return bound.result;
  } catch { return { kind: "unavailable", reason: "invalid_receipt" }; }
}
