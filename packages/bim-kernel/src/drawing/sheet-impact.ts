// SPDX-License-Identifier: Apache-2.0
/**
 * Sheet impact analysis bedrock.
 *
 * Given two model snapshots (`beforeModel` and `afterModel`) and an optional
 * `ModelDiffSummary`, determines which drawing sheets are affected by the
 * changes and computes exact paper-space highlight rectangles (mm) for every
 * changed record, viewport element, annotation, and schedule on each sheet.
 *
 * Shared across the editor's Visual Branch Diff, Agent Proposal Review Queue,
 * and `@permitzip/bim-script` (`documents.impactedSheets`).
 */
import { detailItemBounds } from "../annotation/detailing";
import { markupBounds } from "../annotation/markups";
import { documentIndex } from "../commands/views";
import { disciplineCovers } from "../disciplines/registry";
import type { DrawingItem } from "../documents";
import { levelOf } from "../fields/providers/level-room";
import { compareModels, type ElementDiffStatus, type ModelDiffSummary } from "../graph/model-diff";
import { viewLevelNames } from "../levels";
import { evaluateSchedule } from "../schedules/schedule";
import { DEFAULT_PARTITION, type BimElement, type ModelState, type Sheet, type Vec2, type ViewElement } from "../types";
import { viewMapping } from "../view-mapping/mapping";
import { elementsAabb } from "../view3d";
import { frameForViewport, modelToPaper, sheetViewports, visiblePlanParts, type ViewFrame } from "./views";

export interface SheetPaperRect {
  readonly min: Vec2;
  readonly max: Vec2;
}

export interface SheetImpactHighlight {
  readonly elementId: string;
  readonly status: ElementDiffStatus;
  readonly label: string;
  readonly min: Vec2;
  readonly max: Vec2;
  readonly viewportId?: string;
}

export interface ImpactedSheet {
  readonly sheetId: string;
  readonly number: string;
  readonly name: string;
  readonly discipline: string;
  readonly changedElementIds: readonly string[];
  readonly reasons: readonly string[];
  readonly highlights: readonly SheetImpactHighlight[];
}

function isLive(el: BimElement | null | undefined): el is BimElement {
  return el !== undefined && el !== null && !("deleted" in el && (el as { deleted?: boolean }).deleted === true);
}

function corners3d(box: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } }) {
  const out: Array<{ x: number; y: number; z: number }> = [];
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) out.push({ x, y, z });
    }
  }
  return out;
}

function unionBoxes(boxes: readonly SheetPaperRect[]): SheetPaperRect | null {
  if (boxes.length === 0) return null;
  return {
    min: { x: Math.min(...boxes.map((b) => b.min.x)), y: Math.min(...boxes.map((b) => b.min.y)) },
    max: { x: Math.max(...boxes.map((b) => b.max.x)), y: Math.max(...boxes.map((b) => b.max.y)) },
  };
}

function drawnItemBox(item: DrawingItem, toPaper: (p: Vec2) => Vec2): SheetPaperRect | null {
  return detailItemBounds(item, toPaper) ?? unionBoxes(item.points.map((p) => toPaper(p)).map((p) => ({ min: p, max: p })));
}

function elementDiscipline(el: BimElement): string | null {
  const part = (el as { partition?: { discipline?: string } }).partition ?? DEFAULT_PARTITION;
  if (typeof part.discipline === "string" && part.discipline.trim()) return part.discipline.trim();
  const rec = el as unknown as Record<string, unknown>;
  if (typeof rec.discipline === "string" && rec.discipline.trim()) return rec.discipline.trim();
  return null;
}

function elementLevelName(model: ModelState, el: BimElement): string | null {
  const lvl = levelOf(model.elements, el);
  return lvl?.name ?? null;
}

function projectElementOntoViewport(
  model: ModelState,
  view: ViewElement,
  frame: ViewFrame,
  elementId: string,
  planParts?: ReadonlyMap<string, unknown> | null,
): SheetPaperRect | null {
  const el = model.elements[elementId];
  if (!isLive(el)) return null;

  const viewLvls = viewLevelNames(model, view.props?.level);
  if (viewLvls && viewLvls.size > 0 && (view.viewType === "floor_plan" || view.viewType === "ceiling_plan")) {
    const elLvl = elementLevelName(model, el);
    if (elLvl && !viewLvls.has(elLvl)) return null;
  }

  if (el.kind === "part" && planParts) {
    if (!planParts.has(elementId)) return null;
  } else {
    const viewDisc = typeof view.props?.discipline === "string" ? view.props.discipline : undefined;
    const elDisc = elementDiscipline(el);
    if (viewDisc && elDisc && viewDisc !== "coordination" && viewDisc !== "general" && !disciplineCovers(viewDisc, elDisc)) {
      return null;
    }
  }

  const index = documentIndex(model);
  const drawn = (index.itemsByOwner.get(view.id) ?? []).find((i) => i.id === elementId);
  if (drawn && !drawn.deleted && drawn.points.length > 0) {
    const box = drawnItemBox(drawn, (p) => modelToPaper(frame, p));
    if (box) return { min: { x: box.min.x - 2, y: box.min.y - 2 }, max: { x: box.max.x + 2, y: box.max.y + 2 } };
  }

  let mapping: ReturnType<typeof viewMapping> | null = null;
  try {
    mapping = viewMapping(model, view);
  } catch {
    mapping = null;
  }
  if (!mapping || mapping.modelReason !== null) return null;
  const aabb = elementsAabb(model, [elementId]);
  if (!aabb) return null;
  const pts = corners3d(aabb).map((c) => {
    const d = mapping!.toDrawing(c);
    return modelToPaper(frame, { x: d.u, y: d.v });
  });
  const box = unionBoxes(pts.map((p) => ({ min: p, max: p })));
  if (!box) return null;

  const left = frame.center.x - frame.size.x / 2;
  const top = frame.center.y - frame.size.y / 2;
  if (box.max.x < left || box.min.x > left + frame.size.x || box.max.y < top || box.min.y > top + frame.size.y) {
    return null;
  }
  const pad = 2.5;
  return {
    min: { x: Math.max(left, box.min.x - pad), y: Math.max(top, box.min.y - pad) },
    max: { x: Math.min(left + frame.size.x, box.max.x + pad), y: Math.min(top + frame.size.y, box.max.y + pad) },
  };
}

function scheduleDiffChanged(beforeModel: ModelState, afterModel: ModelState, view: ViewElement): boolean {
  const def = (view.props as { schedule?: Parameters<typeof evaluateSchedule>[1] } | undefined)?.schedule;
  if (!def) return false;
  try {
    const b = evaluateSchedule(beforeModel, def);
    const a = evaluateSchedule(afterModel, def);
    return JSON.stringify(b.rows) !== JSON.stringify(a.rows);
  } catch {
    return false;
  }
}

/**
 * Finds all drawing sheets impacted by the difference between `beforeModel` and
 * `afterModel`, along with exact paper-space highlight boxes (mm) for changed
 * elements, schedule viewports, and sheet-owned annotations.
 */
export function findImpactedSheets(
  beforeModel: ModelState,
  afterModel: ModelState,
  precomputedDiff?: ModelDiffSummary,
): readonly ImpactedSheet[] {
  const diff = precomputedDiff ?? compareModels(beforeModel, afterModel);
  if (diff.changedIds.length === 0) return [];

  const statusById = new Map<string, { status: ElementDiffStatus; label: string }>();
  for (const r of diff.added) statusById.set(r.id, { status: "added", label: r.label });
  for (const r of diff.modified) statusById.set(r.id, { status: "modified", label: r.label });
  for (const r of diff.removed) statusById.set(r.id, { status: "removed", label: r.label });
  const changedSet = new Set(diff.changedIds);

  const sheetIds = new Set<string>();
  for (const el of Object.values(afterModel.elements)) {
    if (isLive(el) && el.kind === "sheet") sheetIds.add(el.id);
  }
  for (const el of Object.values(beforeModel.elements)) {
    if (isLive(el) && el.kind === "sheet") sheetIds.add(el.id);
  }

  const beforeIdx = documentIndex(beforeModel);
  const afterIdx = documentIndex(afterModel);
  const impacted: (ImpactedSheet & { readonly sortOrder: number })[] = [];

  for (const sheetId of sheetIds) {
    const afterSheet =
      isLive(afterModel.elements[sheetId]) && afterModel.elements[sheetId]?.kind === "sheet"
        ? (afterModel.elements[sheetId] as Sheet)
        : null;
    const beforeSheet =
      isLive(beforeModel.elements[sheetId]) && beforeModel.elements[sheetId]?.kind === "sheet"
        ? (beforeModel.elements[sheetId] as Sheet)
        : null;
    const sheet = afterSheet ?? beforeSheet;
    if (!sheet) continue;

    const hitElements = new Set<string>();
    const reasons: string[] = [];
    const reasonSet = new Set<string>();
    const highlights: SheetImpactHighlight[] = [];
    const addReason = (r: string) => {
      if (!reasonSet.has(r)) {
        reasonSet.add(r);
        reasons.push(r);
      }
    };

    // 1. Direct sheet record change
    if (changedSet.has(sheetId)) {
      hitElements.add(sheetId);
      const st = statusById.get(sheetId)?.status ?? "modified";
      addReason(st === "added" ? "New sheet added" : st === "removed" ? "Sheet removed" : "Sheet title block or properties changed");
    }

    // 2. Direct sheet-owned drawing items (notes, markups, detail items, tags, dimensions)
    for (const idx of [beforeIdx, afterIdx]) {
      const ownItems = [...(idx.itemsByOwner.get(sheetId) ?? []), ...(idx.markupsBySheet.get(sheetId) ?? [])];
      for (const item of ownItems) {
        if (!changedSet.has(item.id)) continue;
        const info = statusById.get(item.id);
        if (!info) continue;
        hitElements.add(item.id);
        addReason(item.note ? `Sheet note ${info.status}` : `Sheet annotation "${info.label}" ${info.status}`);
        const box = item.markup ? markupBounds(item) : drawnItemBox(item, (p) => p);
        if (box && !highlights.some((h) => h.elementId === item.id && !h.viewportId)) {
          highlights.push({
            elementId: item.id,
            status: info.status,
            label: info.label,
            min: { x: box.min.x - 3, y: box.min.y - 3 },
            max: { x: box.max.x + 3, y: box.max.y + 3 },
          });
        }
      }
    }

    // 3. Viewports & schedule viewports on the sheet
    const vpPairs = [
      ...(afterSheet ? sheetViewports(afterModel, afterSheet).map((p) => ({ ...p, model: afterModel })) : []),
      ...(beforeSheet ? sheetViewports(beforeModel, beforeSheet).map((p) => ({ ...p, model: beforeModel })) : []),
    ];
    const seenVp = new Set<string>();
    for (const { viewport, view, model } of vpPairs) {
      const vpKey = `${viewport.id}:${view.id}`;
      if (seenVp.has(vpKey)) continue;
      seenVp.add(vpKey);

      const frame = frameForViewport(model, viewport, view);
      const vpBox: SheetPaperRect = {
        min: { x: frame.center.x - frame.size.x / 2, y: frame.center.y - frame.size.y / 2 },
        max: { x: frame.center.x + frame.size.x / 2, y: frame.center.y + frame.size.y / 2 },
      };

      if (changedSet.has(viewport.id) || changedSet.has(view.id)) {
        hitElements.add(changedSet.has(view.id) ? view.id : viewport.id);
        addReason(`Viewport "${view.name}" updated`);
        highlights.push({
          elementId: view.id,
          status: statusById.get(view.id)?.status ?? "modified",
          label: view.name,
          min: vpBox.min,
          max: vpBox.max,
          viewportId: viewport.id,
        });
      }

      if (view.viewType === "schedule") {
        if (beforeSheet && afterSheet && scheduleDiffChanged(beforeModel, afterModel, view)) {
          hitElements.add(view.id);
          addReason(`Schedule "${view.name}" rows changed`);
          highlights.push({
            elementId: diff.changedIds[0] ?? view.id,
            status: "modified",
            label: view.name,
            min: vpBox.min,
            max: vpBox.max,
            viewportId: viewport.id,
          });
        }
        continue;
      }

      // Graphical viewport (plan, RCP, section, elevation, detail, 3d)
      const isPlan = view.viewType === "floor_plan" || view.viewType === "ceiling_plan";
      const beforePlanParts = isPlan && beforeSheet ? visiblePlanParts(beforeModel, view) : null;
      const afterPlanParts = isPlan && afterSheet ? visiblePlanParts(afterModel, view) : null;
      let vpMatchedCount = 0;
      for (const id of diff.changedIds) {
        const info = statusById.get(id);
        if (!info) continue;
        const projAfter = afterSheet ? projectElementOntoViewport(afterModel, view, frame, id, afterPlanParts) : null;
        const projBefore = beforeSheet ? projectElementOntoViewport(beforeModel, view, frame, id, beforePlanParts) : null;
        const boxes = [projBefore, projAfter].filter((b): b is SheetPaperRect => b !== null);
        const merged = unionBoxes(boxes);
        if (!merged) continue;
        hitElements.add(id);
        vpMatchedCount++;
        highlights.push({
          elementId: id,
          status: info.status,
          label: info.label,
          min: merged.min,
          max: merged.max,
          viewportId: viewport.id,
        });
      }
      if (vpMatchedCount > 0) {
        addReason(`Shows ${vpMatchedCount} change${vpMatchedCount === 1 ? "" : "s"} in "${view.name}"`);
      }
    }

    if (hitElements.size > 0) {
      const sheetRec = sheet as unknown as { title?: string; name?: string; discipline?: string; sortOrder?: number };
      impacted.push({
        sheetId: sheet.id,
        number: sheet.number,
        name: sheetRec.title || sheetRec.name || sheet.number,
        discipline: sheetRec.discipline ?? "general",
        changedElementIds: [...hitElements],
        reasons,
        highlights,
        sortOrder: sheetRec.sortOrder ?? 9999,
      });
    }
  }

  impacted.sort((a, b) => a.sortOrder - b.sortOrder || a.number.localeCompare(b.number, undefined, { numeric: true }));
  return impacted.map(({ sortOrder: _s, ...rest }) => rest);
}
