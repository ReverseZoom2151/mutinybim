import {
  canonicalJson, commandSchema, elementsOfKind, executeCommand, joinLinesInBox, lineJoinsOf, resolveBoundBody, surfaceBoundPlacement,
  withUpgradePolicy, type Command, type ModelState, type Slab, type Vec2,
} from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { hasSliceFeature, onWorking, sliceOf } from "./working";

type OpeningRequest = {
  /** Existing slab id. The slab must already have an area placement. */
  readonly slab: string;
  /** Opposite corners, in model plan coordinates. */
  readonly from: PlanPoint;
  readonly to: PlanPoint;
};

export type SlabOpeningSpec = OpeningRequest & (
  | { readonly mode?: "preview" }
  | { readonly mode: "stage"; readonly expectedRevision: number; readonly expectedSlabVersion: number }
);

export type SlabOpeningResult = {
  readonly slabId: string;
  readonly revision: number;
} & (
  | {
    readonly status: "preview" | "staged";
    readonly slabVersion: number;
    readonly levelId: string;
    readonly outline: readonly PlanPoint[];
    readonly area: Measure;
    readonly existingHoles: number;
    readonly changedIds: readonly string[];
  }
  | { readonly status: "refused"; readonly reason: string; readonly affectedIds?: readonly string[] }
);

function coordinates(point: PlanPoint): Vec2 | null {
  if (point.x.kind !== "length" || point.y.kind !== "length") return null;
  return {
    x: Math.round(measureIn(point.x, "mm") * 1000) / 1000,
    y: Math.round(measureIn(point.y, "mm") * 1000) / 1000,
  };
}

function typedPoint(p: Vec2): PlanPoint {
  return { x: measure("length", p.x, "mm"), y: measure("length", p.y, "mm") };
}

function placementOnly(slab: Slab) {
  const { placement: _shape, version: _version, authoredRev: _revisions, ...rest } = slab;
  return rest;
}

type PlanBox = { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };

/** Slab surface reads use the outer face, even through holes. Don't take an
 * unchanged surface-bound body as evidence that the hole preserves its support. */
function nearbyBoundSources(model: ModelState, slab: Slab, box: PlanBox): string[] {
  const affected = new Set<string>();
  for (const level of elementsOfKind(model.elements, "level")) {
    for (const id of joinLinesInBox(model.elements, level.id, box)) {
      const el = model.elements[id];
      const p = surfaceBoundPlacement(el);
      if (!el || !p) continue;
      const plausible = [p.topSurface, p.baseSurface].filter((b) => b && (
        b.elementId === slab.id || (b.elementId === undefined && (b.to === "floor" || b.to === "structure"))
      ));
      if (plausible.length === 0) continue;
      // Indexed cells include nearby lines. Discard definitely disjoint bodies
      // without mistaking the broad-phase box for exact intersection evidence.
      const outline = lineJoinsOf(model.elements, el.id)?.outline;
      if (outline?.length && (
        outline.every((q) => q.x < box.minX) || outline.every((q) => q.x > box.maxX) ||
        outline.every((q) => q.y < box.minY) || outline.every((q) => q.y > box.maxY)
      )) continue;
      const current = resolveBoundBody(model, el);
      if (!current?.ok || current.sourceIds.includes(slab.id) || plausible.some((b) => b?.elementId === slab.id)) {
        affected.add(id);
        if (affected.size >= 20) return [...affected].sort();
      }
    }
  }
  return [...affected].sort();
}

/** Preview or stage one rectangular through-hole. The script never commits it. */
export function slabThroughOpening(ctx: ScriptContext, spec: SlabOpeningSpec): SlabOpeningResult {
  return onWorking(ctx, "building.slabThroughOpening", (model) => {
    const revision = Number(model.revision);
    const base = { slabId: spec.slab, revision };
    const refuse = (reason: string, affectedIds?: readonly string[]): SlabOpeningResult => ({
      ...base, status: "refused", reason, ...(affectedIds === undefined ? {} : { affectedIds }),
    });
    const slab = model.elements[spec.slab];
    if (slab?.kind !== "slab") return refuse("Read the existing native slab by its id.");
    if (spec.mode === "stage" && (spec.expectedRevision !== revision || spec.expectedSlabVersion !== slab.version)) {
      return refuse("The preview no longer matches this revision and slab version. Preview the opening again.");
    }
    // Surface bindings and other derived records may follow an edited slab.
    // Don't infer that no other record changes from a fragment of the model.
    if (sliceOf(ctx)?.complete !== true) return refuse("Read a complete snapshot before checking whether the opening changes any other record.");
    const p = slab.placement;
    if (p?.kind !== "area" || (p.slope && p.slope.rise !== 0)) return refuse("This check needs an existing flat slab with an area placement.");
    if (model.elements[p.levelId]?.kind !== "level") return refuse("Read the slab's own level before placing an opening.");
    const a = coordinates(spec.from);
    const b = coordinates(spec.to);
    if (!a || !b || ![a.x, a.y, b.x, b.y].every(Number.isFinite) || a.x === b.x || a.y === b.y) {
      return refuse("Give two finite length coordinates at opposite corners of a nonzero rectangle.");
    }
    const x0 = Math.min(a.x, b.x);
    const x1 = Math.max(a.x, b.x);
    const y0 = Math.min(a.y, b.y);
    const y1 = Math.max(a.y, b.y);
    const areaM2 = ((x1 - x0) * (y1 - y0)) / 1e6;
    if (!Number.isFinite(areaM2)) return refuse("The opening area is outside the supported numeric range.");
    // Area placement holes are clockwise. The native placement command owns
    // containment and overlap with all existing holes, including edge contact.
    const hole = [{ x: x0, y: y0 }, { x: x0, y: y1 }, { x: x1, y: y1 }, { x: x1, y: y0 }];
    const holes = p.holes ?? [];
    const placement = { ...p, outline: [...p.outline], holes: [...holes.map((ring) => [...ring]), hole] };
    const command: Extract<Command, { type: "set_element_placement" }> = { type: "set_element_placement", elementId: slab.id, placement };
    if (!commandSchema.safeParse(command).success) return refuse("This slab and opening do not fit the native area placement command.");
    const result = withUpgradePolicy((feature) => hasSliceFeature(ctx, feature), () => executeCommand(model, command));
    if (!result.ok) return refuse(result.error.message, result.error.elementIds);
    const bound = nearbyBoundSources(model, slab, { minX: x0, minY: y0, maxX: x1, maxY: y1 });
    if (bound.length) return refuse("Nearby surface-bound elements may rely on the part of the slab this opening would remove. Review their support first.", bound);
    const otherIds = [...new Set([...result.changedIds.filter((id) => id !== slab.id), ...result.removedIds])];
    if (otherIds.length || result.addedConnections.length || result.removedConnections.length || result.model.settings !== model.settings) {
      return refuse("The native edit also changes other model records or connections. This opening check leaves them alone.", otherIds.slice(0, 20));
    }
    const after = result.model.elements[slab.id];
    if (after?.kind !== "slab" || !result.changedIds.includes(slab.id) || canonicalJson(after.placement) !== canonicalJson(placement) ||
        canonicalJson(placementOnly(after)) !== canonicalJson(placementOnly(slab))) {
      return refuse("The native edit did not preserve the slab's other fields and prior holes.");
    }
    if (spec.mode === "stage") ctx.edit(command);
    return {
      ...base, status: spec.mode === "stage" ? "staged" : "preview", slabVersion: slab.version, levelId: p.levelId,
      outline: hole.map(typedPoint), area: measure("area", areaM2, "m2"),
      existingHoles: holes.length, changedIds: result.changedIds,
    };
  });
}
