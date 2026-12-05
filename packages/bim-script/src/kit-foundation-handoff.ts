import { SITE_ID, modelToShared, siteOf, type SitePoint } from "@permitzip/bim-kernel";
import { type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { handoffSource, handoffValue, savedHandoff, type HandoffSnapshot, type HandoffSourcePin, type HandoffSourceReceipt, type HandoffValue } from "./handoff-evidence";

export interface FoundationAnchorReference {
  readonly id: string;
  readonly padId: string;
  readonly levelId: string;
  readonly at: { readonly x: Measure; readonly y: Measure };
  /** Source elevation relative to the named saved native level, not to the top of the footing. */
  readonly levelOffset: Measure;
  readonly source: HandoffSourcePin;
}

export interface FoundationGroundReference {
  readonly padId: string;
  readonly station: string;
  readonly verticalDatum: string;
  readonly elevation: Measure;
  readonly source: HandoffSourcePin;
}

export interface FoundationReactions {
  readonly forceX?: Measure;
  readonly forceY?: Measure;
  readonly forceZ?: Measure;
  readonly momentX?: Measure;
  readonly momentY?: Measure;
  readonly momentZ?: Measure;
}

export interface FoundationReactionReference {
  readonly padId: string;
  readonly anchorId?: string;
  readonly loadCase: string;
  /** Identify the axes in the source. Never combine or silently rotate signed reactions. */
  readonly axes: string;
  readonly values: FoundationReactions;
  readonly source: HandoffSourcePin;
}

export interface FoundationHandoffSpec {
  readonly expected?: HandoffSnapshot;
  readonly pads: readonly string[];
  readonly anchors?: readonly FoundationAnchorReference[];
  readonly lines?: readonly { readonly id: string; readonly fromAnchor: string; readonly toAnchor: string }[];
  readonly ground?: readonly FoundationGroundReference[];
  readonly reactions?: readonly FoundationReactionReference[];
}

type Length = HandoffValue<"length">;
type Point = { readonly x: Length; readonly y: Length; readonly z: Length };
type ReactionValues = {
  readonly [K in keyof FoundationReactions]?: K extends `force${string}` ? HandoffValue<"force"> : HandoffValue<"moment">;
};

interface PadPlacement {
  readonly id: string;
  readonly label: string;
  readonly levelId: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly topZMm: number;
}

export interface FoundationHandoffReport {
  readonly schema: "foundation-anchor-handoff/1";
  readonly snapshot: HandoffSnapshot;
  readonly frame: { readonly crsCode: string | null; readonly verticalDatum: string | null };
  readonly pads: readonly {
    readonly id: string; readonly label: string | null;
    readonly level: { readonly id: string; readonly name: string; readonly elevation: Length } | null;
    readonly modelPosition: Point | null; readonly sharedPosition: Point | null;
    readonly unresolved: readonly string[];
  }[];
  readonly anchors: readonly {
    readonly id: string; readonly padId: string; readonly levelId: string; readonly source: HandoffSourceReceipt;
    readonly modelPosition: Point | null; readonly sharedPosition: Point | null; readonly unresolved: readonly string[];
  }[];
  readonly lines: readonly {
    readonly id: string; readonly fromAnchor: string; readonly toAnchor: string;
    readonly planLength: Length | null; readonly rise: Length | null; readonly slope: HandoffValue<"slope"> | null;
    readonly unresolved: readonly string[];
  }[];
  readonly ground: readonly {
    readonly padId: string; readonly station: string; readonly verticalDatum: string;
    readonly elevation: Length | null; readonly source: HandoffSourceReceipt; readonly unresolved: readonly string[];
  }[];
  readonly reactions: readonly {
    readonly padId: string; readonly anchorId?: string; readonly loadCase: string; readonly axes: string; readonly source: HandoffSourceReceipt;
    readonly values: ReactionValues; readonly unresolved: readonly string[];
  }[];
  readonly purpose: "reference_only";
}

const MAX_ROWS = 50;
const mm = (value: number): Length => ({ kind: "length", unit: "mm", value });
const point = (p: SitePoint): Point => ({ x: mm(p.x), y: mm(p.y), z: mm(p.z) });
const attachmentKey = (row: FoundationReactionReference): string => JSON.stringify([row.padId, row.anchorId ?? null, row.loadCase]);
const forceFields = ["forceX", "forceY", "forceZ"] as const;
const momentFields = ["momentX", "momentY", "momentZ"] as const;

function unique(items: readonly string[], label: string): void {
  if (new Set(items).size !== items.length || items.some((id) => !id.trim())) throw new ScriptRunError(`Give each ${label} a unique non-empty key.`);
}

/** A read-only structural source package, independent of any sizing or reaction calculator. */
export function foundationHandoff(ctx: ScriptContext, spec: FoundationHandoffSpec): FoundationHandoffReport {
  const groups = [spec.pads, spec.anchors, spec.lines, spec.ground, spec.reactions];
  if (spec.pads.length === 0 || groups.some((rows) => (rows?.length ?? 0) > MAX_ROWS)) {
    throw new ScriptRunError(`Give at least one pad and at most ${MAX_ROWS} rows in each foundation handoff section.`);
  }
  unique(spec.pads, "pad");
  unique((spec.anchors ?? []).map((r) => r.id), "anchor");
  unique((spec.lines ?? []).map((r) => r.id), "reference line");
  unique((spec.reactions ?? []).map(attachmentKey), "reaction target and load case");
  return savedHandoff(ctx, "building.foundationHandoff", spec.expected, (model) => {
    const native = ctx.read<readonly (PadPlacement | null)[]>("struct.foundation_pad_references", spec.pads);
    const padIds = new Set(native.flatMap((p) => p ? [p.id] : []));
    const site = siteOf(model);
    const frame = {
      crsCode: site.crs?.crsCode?.trim() || null,
      verticalDatum: site.crs?.verticalDatum?.trim() || null,
    };
    const surveyed = model.elements[SITE_ID]?.kind === "site" && frame.crsCode !== null && frame.verticalDatum !== null;
    const shared = (p: SitePoint): Point | null => {
      if (!surveyed) return null;
      const { eastWest, northSouth, elevation } = modelToShared(site, p);
      return point({ x: eastWest, y: northSouth, z: elevation });
    };
    const positions = new Map<string, SitePoint>();
    const anchorTargets = new Map((spec.anchors ?? []).map((row) => [row.id, row.padId]));
    const anchors = (spec.anchors ?? []).map((row) => {
      const source = handoffSource(model, row.source);
      const unresolved: string[] = [];
      const level = model.elements[row.levelId];
      const x = handoffValue(row.at.x, "length", "mm"), y = handoffValue(row.at.y, "length", "mm");
      const offset = handoffValue(row.levelOffset, "length", "mm");
      if (!padIds.has(row.padId)) unresolved.push("Pad is not available in the selected native scope.");
      if (level?.kind !== "level") unresolved.push("The named reference level was not read.");
      if (!x || !y || !offset) unresolved.push("Anchor coordinates and offset must be typed lengths.");
      if (source.status !== "pinned") unresolved.push("The anchor source has no matching saved pin.");
      const z = level?.kind === "level" && offset ? level.elevationMm + offset.value : NaN;
      if (level?.kind === "level" && offset && !Number.isFinite(z)) unresolved.push("The anchor elevation is out of range.");
      const p = !unresolved.length && x && y ? { x: x.value, y: y.value, z } : null;
      if (p) positions.set(row.id, p);
      return { id: row.id, padId: row.padId, levelId: row.levelId, source, modelPosition: p ? point(p) : null, sharedPosition: p ? shared(p) : null, unresolved };
    });
    const lines = (spec.lines ?? []).map((row) => {
      const from = positions.get(row.fromAnchor), to = positions.get(row.toAnchor);
      const base = { id: row.id, fromAnchor: row.fromAnchor, toAnchor: row.toAnchor };
      if (!from || !to) return { ...base, planLength: null, rise: null, slope: null, unresolved: ["Both anchor references are required."] };
      const span = Math.hypot(to.x - from.x, to.y - from.y), dz = to.z - from.z;
      const grade = dz / span * 100;
      if (!Number.isFinite(span) || !Number.isFinite(dz) || !Number.isFinite(grade)) {
        return { ...base, planLength: null, rise: null, slope: null, unresolved: ["The plan run is zero or the line is out of range."] };
      }
      return { ...base, planLength: mm(span), rise: mm(dz), slope: { kind: "slope" as const, unit: "%" as const, value: grade }, unresolved: [] };
    });
    const ground = (spec.ground ?? []).map((row) => {
      const source = handoffSource(model, row.source);
      const elevation = handoffValue(row.elevation, "length", "mm");
      const unresolved: string[] = [];
      if (!padIds.has(row.padId)) unresolved.push("Ground row does not name a selected native pad.");
      if (!row.station.trim()) unresolved.push("Name the ground or boring station.");
      if (!frame.verticalDatum || row.verticalDatum.trim() !== frame.verticalDatum) unresolved.push("The ground datum is not established as the saved model's vertical datum.");
      if (!elevation) unresolved.push("A typed ground elevation is required.");
      if (source.status !== "pinned") unresolved.push("The ground schedule has no matching saved pin.");
      return { padId: row.padId, station: row.station, verticalDatum: row.verticalDatum, elevation: elevation ?? null, source, unresolved };
    });
    const reactions = (spec.reactions ?? []).map((row) => {
      const source = handoffSource(model, row.source);
      const unresolved: string[] = [];
      if (!padIds.has(row.padId)) unresolved.push("Reaction row does not name a selected native pad.");
      if (row.anchorId !== undefined && (!positions.has(row.anchorId) || anchorTargets.get(row.anchorId) !== row.padId)) {
        unresolved.push("Reaction anchor is unresolved or belongs to a different pad.");
      }
      if (!row.loadCase.trim() || !row.axes.trim()) unresolved.push("Name the load case and the source axes.");
      if (source.status !== "pinned") unresolved.push("The reaction schedule has no matching saved pin.");
      const values: ReactionValues = {
        ...Object.fromEntries(forceFields.map((f) => [f, handoffValue(row.values[f], "force", "N")])),
        ...Object.fromEntries(momentFields.map((f) => [f, handoffValue(row.values[f], "moment", "N.m")])),
      };
      for (const f of [...forceFields, ...momentFields]) if (row.values[f] !== undefined && !values[f]) unresolved.push(`The reaction ${f} has the wrong kind or is not finite.`);
      if (!Object.values(values).some(Boolean)) unresolved.push("No typed reaction component was supplied.");
      return { padId: row.padId, ...(row.anchorId === undefined ? {} : { anchorId: row.anchorId }), loadCase: row.loadCase, axes: row.axes, source, values, unresolved };
    });
    const pads = spec.pads.map((id, i) => {
      const pad = native[i];
      const level = pad ? model.elements[pad.levelId] : undefined;
      const unresolved: string[] = [];
      const p = pad ? { ...pad.position, z: pad.topZMm } : null;
      if (!p) unresolved.push("The modeled pad or its point placement was not read.");
      if (!surveyed) unresolved.push("No named projected CRS and vertical datum were read. Positions are local only.");
      if (!anchors.some((row) => row.padId === id && row.modelPosition)) unresolved.push("No pinned anchor reference on this pad.");
      if (!ground.some((row) => row.padId === id && !row.unresolved.length)) unresolved.push("No matching pinned ground evidence for this pad.");
      if (!reactions.some((row) => row.padId === id && !row.unresolved.length)) unresolved.push("No matching pinned reactions for this pad.");
      return { id, label: pad?.label ?? null, level: level?.kind === "level" ? { id: level.id, name: level.name, elevation: mm(level.elevationMm) } : null,
        modelPosition: p ? point(p) : null, sharedPosition: p ? shared(p) : null, unresolved };
    });
    return { schema: "foundation-anchor-handoff/1", snapshot: { modelId: model.modelId, revision: model.revision },
      frame, pads, anchors, lines, ground, reactions, purpose: "reference_only" };
  });
}
