import { KIND_UNITS, convert } from "@permitzip/bim-units";
import { z } from "zod";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import type { Command } from "../commands";
import { roundVec } from "../geometry";
import { boxOf, cleanOutline, outlineProblem } from "../spaces/space-geometry";
import { siteOf } from "../site";
import type { ModelState, Vec2 } from "../types";
import { drawingSiteAlignment, normalizeDrawingFeatures, type AcceptedDrawingCoordinates } from "./coordinate-setup";
import type { DrawingIntakeReceipt } from "./drawing-intake";

const token = z.string().min(1).max(200).refine((value) => value === value.trim() && !/[\u0000-\u001f]/.test(value));
const length = z.object({ value: z.number().finite().positive(), unit: z.enum(KIND_UNITS.length) }).strict();
export const nativeDrawingMappingSchema = z.object({
  layers: z.array(z.discriminatedUnion("kind", [
    z.object({ layer: token, kind: z.literal("wall"), thickness: length, height: length }).strict(),
    z.object({ layer: token, kind: z.literal("slab"), thickness: length }).strict(),
  ])).min(1).max(100),
  /** Exact local feature keys on the active source revision. An empty set only lists candidates. */
  select: z.array(token).max(50),
}).strict().superRefine(({ layers, select }, ctx) => {
  if (new Set(layers.map((rule) => rule.layer)).size !== layers.length) ctx.addIssue({ code: "custom", path: ["layers"], message: "Map a drawing layer only once." });
  if (new Set(select).size !== select.length) ctx.addIssue({ code: "custom", path: ["select"], message: "Select each exact feature key only once." });
});

type Create = Extract<Command, { type: "create_element" }>;
type Mapping = z.input<typeof nativeDrawingMappingSchema>;
type Reason = "layer_not_mapped" | "feature_missing" | "wrong_geometry_for_layer" | "off_level" | "invalid_outline"
  | "other_outline_crosses_or_nests" | "already_present" | "geometry_repeated" | "unsupported_dimensions";

type Candidate =
  | { readonly localKey: string; readonly featureId: string; readonly layer: string | null; readonly selected: boolean; readonly state: "proposed"; readonly elementId: string; readonly command: Create }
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
  readonly commands: readonly Create[];
}

const hash = (value: unknown) => sha256HexOf(canonicalJson(value));
const lex = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const dimensionMm = (value: { value: number; unit: Mapping["layers"][number]["thickness"]["unit"] }) => convert(value.value, value.unit, "mm");
const MAX_FEATURES = 2_000;
const MIN_WALL_MM = 1;
const LEVEL_EPS_MM = 0.01;
const PLAN_LIMIT_MM = 1e9;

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
  const selection = new Set(mapping.select);
  const sorted = [...normalized.features].sort((a, b) => lex(a.localKey, b.localKey));
  const usableZ = (z0: number) => Number.isFinite(z0) && Math.abs(z0 - level.elevationMm) <= LEVEL_EPS_MM;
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
  const geometryKey = (command: Create) => {
    const p = command.placement;
    if (p.kind === "line") return wallKey(p.start, p.end);
    if (p.kind === "area") return slabKey(p.outline);
    return canonicalJson([command.kind, p]);
  };
  const already = new Set<string>();
  for (const row of Object.values(model.elements)) {
    if (row.kind !== "wall" && row.kind !== "slab") continue;
    const frame = row.placement?.levelId ?? row.partition?.level;
    if (frame !== level.id && frame !== level.name) continue;
    already.add(row.kind === "wall" ? wallKey(row.start, row.end) : slabKey(row.outline));
  }
  const draft: Candidate[] = sorted.map((feature) => {
    const base = { localKey: feature.localKey, featureId: feature.id, layer: feature.layer, selected: selection.has(feature.localKey) };
    const refusal = (reason: Reason, detail?: string): Candidate => ({ ...base, state: "not_proposed", reason, ...(detail ? { detail } : {}) });
    const rule = feature.layer === null ? undefined : ruleMap.get(feature.layer);
    if (!rule) return refusal("layer_not_mapped");
    if (feature.points.some((p) => !usableZ(p.z))) return refusal("off_level", "This linework is not in the accepted storey's elevation plane.");
    if (feature.points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y) || Math.max(Math.abs(x), Math.abs(y)) > PLAN_LIMIT_MM)) return refusal("wrong_geometry_for_layer", "Coordinates exceed the supported native range.");
    const thicknessMm = dimensionMm(rule.thickness);
    if (!Number.isFinite(thicknessMm) || thicknessMm > 10_000 || thicknessMm < 1) return refusal("unsupported_dimensions", "Thickness must resolve to 1–10,000 mm.");
    const points = feature.points.map(roundVec);
    const id = `cad-native-${hash([receipt.id, normalized.coordinateSetupId, feature.id, rule]).slice(0, 40)}`;
    if (model.elements[id]) return refusal("already_present", "This exact drawing feature was already materialized.");
    const baseCommand = { type: "create_element" as const, levelId: level.id, elementId: id };
    let command: Create;
    if (rule.kind === "wall") {
      const heightMm = dimensionMm(rule.height);
      if (!Number.isFinite(heightMm) || heightMm > 100_000 || heightMm < 1) return refusal("unsupported_dimensions", "Height must resolve to 1–100,000 mm.");
      const [start, end] = points;
      if (feature.closed || points.length !== 2 || !start || !end || Math.hypot(end.x - start.x, end.y - start.y) < MIN_WALL_MM) {
        return refusal("wrong_geometry_for_layer", "Use a straight two-point wall centreline, not a closed outline or chain.");
      }
      command = { ...baseCommand, kind: "wall", placement: { kind: "line", start, end }, size: { thicknessMm, heightMm } };
    } else {
      if (!feature.closed || feature.kind !== "polyline" || points.length > 64) return refusal("wrong_geometry_for_layer", "Use a closed straight outline of at most 64 vertices.");
      const outline: Vec2[] = cleanOutline(points);
      const problem = outlineProblem(outline);
      if (problem || new Set(outline.map((p) => canonicalJson(p))).size !== outline.length) return refusal("invalid_outline", problem ?? "This outline repeats a nonconsecutive corner.");
      const bounds = boxOf(outline);
      const other = closedBoxes.find((row) => row.id !== feature.id && overlaps(row.bounds, bounds));
      if (other) return refusal("other_outline_crosses_or_nests", `Closed feature ${other.localKey} overlaps this outline's envelope. This profile does not infer holes or overlapping outlines.`);
      command = { ...baseCommand, kind: "slab", placement: { kind: "area", outline }, size: { thicknessMm } };
    }
    const key = geometryKey(command);
    if (already.has(key)) return refusal("already_present", "This geometry is already represented by a native wall or slab on the accepted storey.");
    shapes.set(key, (shapes.get(key) ?? 0) + 1);
    return { ...base, state: "proposed", elementId: id, command };
  });
  const candidates = draft.map((row): Candidate => {
    if (row.state !== "proposed" || (shapes.get(geometryKey(row.command)) ?? 0) < 2) return row;
    const { elementId: _id, command: _command, ...base } = row;
    return { ...base, state: "not_proposed", reason: "geometry_repeated", detail: "More than one mapped feature proposes the same native geometry." };
  });
  const found = new Set(sorted.map((row) => row.localKey));
  for (const localKey of [...selection].sort(lex)) if (!found.has(localKey)) candidates.push({ localKey, featureId: null, layer: null, selected: true, state: "not_proposed", reason: "feature_missing" });
  const picked = candidates.filter((row) => row.selected);
  const commands = picked.every((row) => row.state === "proposed") ? picked.flatMap((row) => row.state === "proposed" ? [row.command] : []) : [];
  const warnings = [...receipt.warnings, ...receipt.references.map((ref) => `External reference ${ref.name} was not materialized (${ref.state}).`)];
  const result = {
    format: "mutiny-native-drawing-proposal-1" as const, receiptId: receipt.id, coordinateSetupId: normalized.coordinateSetupId, source: normalized.source,
    frame: normalized.frame, levelElevationMm: level.elevationMm, modelRevision: model.revision, candidates, warnings, commands,
  };
  return { ...result, id: `native-drawing:${hash(result)}` };
}
