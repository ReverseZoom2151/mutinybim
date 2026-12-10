import type { BatchCommand } from "../commands/batch";
import type { ViewCommand } from "../commands/views";
import type { ModelState, Vec2, ViewElement } from "../types";
import { anchorInView, type AnchorRef, type DimSpec } from "./annotations";

/**
 * Automatic dimensions in a plan or section: `each` puts one aligned
 * dimension along every run, wall or grid line given (start to end); `chain`
 * puts one continuous string across them through each one's centreline. Every
 * dimension follows its elements. bim_auto_dimension and a script's
 * documents.autoDimension send this same edit.
 */

export interface AutoDimensionOptions {
  readonly mode: "each" | "chain";
  /** Chain only (default horizontal). */
  readonly direction?: "horizontal" | "vertical";
  /** Paper mm from the measured points. */
  readonly offsetMm: number;
  /** Prefix for new item ids (stable per call, so a retry makes the same ids). */
  readonly idPrefix: string;
  /**
   * Leave out what this view already dimensions the same way: `each`, an
   * element whose start and end already carry a dimension here; `chain`, the
   * same elements already in one chain in the same direction. A rerun then
   * adds nothing.
   */
  readonly skipExisting?: boolean;
}

/** The edit that dimensions these elements (null when every one is already dimensioned), and the elements left out. */
export interface AutoDimensionPlan {
  readonly command: ViewCommand | BatchCommand | null;
  /** Element ids left out because the view already dimensions them the same way (`skipExisting`). */
  readonly skipped: readonly string[];
}

const sameRef = (a: AnchorRef | null | undefined, b: AnchorRef): boolean => !!a && a.elementId === b.elementId && a.anchor === b.anchor && (a.index ?? 0) === (b.index ?? 0);

/** The live dimensions drawn in this view, with the references they follow. */
function dimensionsIn(model: Pick<ModelState, "elements">, viewId: string): Array<DimSpec & { readonly refs: readonly (AnchorRef | null)[] }> {
  const out: Array<DimSpec & { readonly refs: readonly (AnchorRef | null)[] }> = [];
  for (const e of Object.values(model.elements)) {
    if (e?.kind !== "drawing_item" || e.ownerId !== viewId || e.shape !== "dimension" || e.deleted) continue;
    const dim = e.dim;
    if (!dim?.refs?.length || dim.textOverride !== undefined) continue;
    out.push({ ...dim, refs: dim.refs });
  }
  return out;
}

/** The one edit that dimensions these elements, or why not, in words. */
export function autoDimensionPlan(model: Pick<ModelState, "elements">, viewId: string, view: ViewElement, elementIds: readonly string[], opts: AutoDimensionOptions): AutoDimensionPlan | string {
  if (view.viewType === "detail") return "Automatic dimensions measure model elements; give a plan or a section.";
  if (opts.skipExisting && new Set(elementIds).size !== elementIds.length) return "Select each element just once when checking existing dimensions.";
  const existing = opts.skipExisting ? dimensionsIn(model, viewId) : [];
  const steps: ViewCommand[] = [];
  const skipped: string[] = [];
  if (opts.mode === "each") {
    for (const id of elementIds) {
      const start: AnchorRef = { elementId: id, anchor: "start" };
      const end: AnchorRef = { elementId: id, anchor: "end" };
      const a = anchorInView(model, view, start);
      const b = anchorInView(model, view, end);
      if (!a || !b) return `Element ${id} isn't a run, wall or grid line in this view (no start and end).`;
      const done = existing.some((d) => d.kind === "aligned" && !d.chain && d.refs.length === 2 && ((sameRef(d.refs[0], start) && sameRef(d.refs[1], end)) || (sameRef(d.refs[0], end) && sameRef(d.refs[1], start))));
      if (done) {
        skipped.push(id);
        continue;
      }
      steps.push({ type: "add_drawing_item", itemId: `${opts.idPrefix}-${id}`.slice(0, 200), ownerId: viewId, shape: "dimension", points: [a, b], dim: { kind: "aligned", refs: [start, end], offsetMm: opts.offsetMm } });
    }
  } else {
    const direction = opts.direction ?? "horizontal";
    const refs: AnchorRef[] = elementIds.map((id) => ({ elementId: id, anchor: "mid" }));
    const points: Vec2[] = [];
    for (const ref of refs) {
      const at = anchorInView(model, view, ref);
      if (!at) return `Element ${ref.elementId} has no centreline or insertion point in this view.`;
      points.push(at);
    }
    if (points.length < 2) return "A chain needs at least two elements.";
    const wanted = new Set(elementIds);
    const done = existing.some((d) => d.kind === "linear" && d.chain === "continuous" && (d.direction ?? "horizontal") === direction && d.refs.length === wanted.size
      && d.refs.every((r) => !!r && r.anchor === "mid" && (r.index ?? 0) === 0 && wanted.has(r.elementId)) && new Set(d.refs.map((r) => r?.elementId)).size === wanted.size);
    if (done) skipped.push(...elementIds);
    else steps.push({ type: "add_drawing_item", itemId: `${opts.idPrefix}-chain`.slice(0, 200), ownerId: viewId, shape: "dimension", points, dim: { kind: "linear", direction, chain: "continuous", refs, offsetMm: opts.offsetMm } });
  }
  const command = steps.length === 0 ? null : steps.length === 1 && steps[0] ? steps[0] : { type: "batch_documents" as const, label: `Dimension ${steps.length} element${steps.length === 1 ? "" : "s"}`, commands: steps };
  return { command, skipped };
}

/** The one edit that dimensions these elements, or why not, in words. */
export function autoDimensionCommand(model: Pick<ModelState, "elements">, viewId: string, view: ViewElement, elementIds: readonly string[], opts: AutoDimensionOptions): ViewCommand | BatchCommand | string {
  const plan = autoDimensionPlan(model, viewId, view, elementIds, { ...opts, skipExisting: false });
  if (typeof plan === "string") return plan;
  if (!plan.command) return "Nothing to dimension.";
  return plan.command;
}
