import { outlineGeometry, pointInPolygon, segmentsCross, type Vec2 } from "@permitzip/bim-kernel";
import { type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { handoffValue, type HandoffSnapshot, type HandoffValue } from "./handoff-evidence";
import { materialFlow, type MaterialFlowEquipment, type MaterialFlowReport, type MaterialFlowRoute, type MaterialFlowZone } from "./kit-material-flow";

/** A machine the alternative needs but deliberately leaves out of the saved model. */
export interface MaterialFlowOmission {
  readonly id: string;
  readonly label: string;
  readonly reason: string;
}
interface Candidate {
  readonly id: string;
  readonly path: MaterialFlowRoute["path"];
  /** Placed native parts this alternative uses, each checked against its named stage. */
  readonly equipment?: readonly MaterialFlowEquipment[];
  readonly omitted?: readonly MaterialFlowOmission[];
}
export interface MaterialFlowAlternativesSpec {
  readonly expected?: HandoffSnapshot;
  readonly zones: readonly MaterialFlowZone[];
  readonly direction: { readonly from: string; readonly to: string };
  /** ID of the explicitly named native zone whose single same-level outline is the plan boundary. */
  readonly corridorZoneId: string;
  readonly assumption: string;
  /** Caller-supplied positive plan distance to the outline or its holes, not an aisle-width requirement. */
  readonly minimumEdgeMargin: Measure;
  readonly alternatives: readonly [Candidate, Candidate];
  /** Cycle or batch figures the reviewer declares. They are repeated, never evaluated. */
  readonly cycleAssumptions?: readonly { readonly id: string; readonly statement: string }[];
}
type AlternativeState = "meets_edge_margin" | "below_edge_margin" | "contacts_or_exits_boundary" | "directed_endpoints_unresolved" | "corridor_unread";
interface AlternativeReview {
  readonly id: string;
  readonly state: AlternativeState;
  readonly declaredPlanLength: HandoffValue<"length">;
  readonly minimumObservedMargin: HandoffValue<"length"> | null;
  readonly closest: { readonly leg: number; readonly boundary: "outline" | "hole"; readonly edge: number; readonly hole?: number } | null;
  readonly equipment: MaterialFlowReport["equipment"];
  readonly omitted: readonly (MaterialFlowOmission & { readonly state: "declared_not_modeled" })[];
}
export interface MaterialFlowAlternativesReview {
  readonly schema: "material-flow-alternatives/1";
  readonly purpose: "directed_plan_geometry_only";
  readonly snapshot: HandoffSnapshot;
  readonly direction: MaterialFlowAlternativesSpec["direction"];
  readonly corridorZoneId: string;
  readonly assumption: string;
  readonly minimumEdgeMargin: HandoffValue<"length">;
  readonly alternatives: readonly AlternativeReview[];
  readonly cycleAssumptions: readonly { readonly id: string; readonly statement: string; readonly state: "declared_not_evaluated" }[];
  readonly notEvaluated: readonly ["throughput", "swept_path", "safety"];
}

type Boundary = NonNullable<AlternativeReview["closest"]>;
const next = <T>(cycle: readonly T[], i: number): T => cycle[(i + 1) % cycle.length]!;
const mm = (value: number): HandoffValue<"length"> => ({ kind: "length", unit: "mm", value });
const phrase = (value: unknown, max: number) => typeof value === "string" && !!value.trim() && value.length <= max;
const distinctIds = (ids: readonly string[]) => ids.every((id) => typeof id === "string" && id.trim() === id && phrase(id, 160)) && new Set(ids).size === ids.length;

function checkDeclarations(input: MaterialFlowAlternativesSpec) {
  const cycles = input.cycleAssumptions ?? [];
  if (cycles.length > 8 || !distinctIds(cycles.map((row) => row.id)) || !cycles.every((row) => phrase(row.statement, 240))) {
    throw new ScriptRunError("Give up to eight cycle assumptions, each with a distinct ID and a short statement.");
  }
  for (const alternative of input.alternatives) {
    const omitted = alternative.omitted ?? [];
    const used = new Set((alternative.equipment ?? []).map((row) => row.partId));
    if (omitted.length > 8 || !distinctIds(omitted.map((row) => row.id)) ||
      !omitted.every((row) => phrase(row.label, 160) && phrase(row.reason, 240) && !used.has(row.id))) {
      throw new ScriptRunError(`List up to eight omitted machines for "${alternative.id}", each with a distinct ID, a label and a reason. An omitted machine cannot also be placed equipment.`);
    }
  }
}

/** Review directed route alternatives against one saved native outline, without proposing edits. */
export function compareMaterialFlowAlternatives(ctx: ScriptContext, input: MaterialFlowAlternativesSpec): MaterialFlowAlternativesReview {
  const minimum = handoffValue(input.minimumEdgeMargin, "length", "mm");
  if (!minimum || minimum.value <= 0 || !input.assumption.trim() || input.assumption.length > 240 ||
    input.alternatives.length !== 2 || new Set(input.alternatives.map((row) => row.id)).size !== 2 ||
    !input.zones.some((zone) => zone.id === input.corridorZoneId)) {
    throw new ScriptRunError("Name two alternatives, one corridor zone, a positive plan edge margin and a short assumption stating what the outline represents.");
  }
  checkDeclarations(input);
  const native = materialFlow(ctx, { expected: input.expected, zones: input.zones, equipment: [],
    routes: input.alternatives.map((candidate) => ({ ...candidate, ...input.direction })) });
  const corridor = native.zones.find((zone) => zone.id === input.corridorZoneId)!;
  const from = native.zones.find((zone) => zone.id === input.direction.from);
  const to = native.zones.find((zone) => zone.id === input.direction.to);
  const point = ({ x, y }: (typeof native.routes)[number]["path"][number]): Vec2 => ({ x: x.value, y: y.value });
  const region = corridor.regions.length === 1 && corridor.levelId && corridor.levelId === from?.levelId && corridor.levelId === to?.levelId
    ? corridor.regions[0] : undefined;
  // Each alternative's equipment is read from the same saved revision as its path.
  const placed = input.alternatives.map((candidate) => candidate.equipment?.length
    ? materialFlow(ctx, { expected: native.snapshot, zones: input.zones, routes: [], equipment: candidate.equipment }).equipment : []);
  const declared = (i: number) => ({ equipment: placed[i]!,
    omitted: (input.alternatives[i]!.omitted ?? []).map(({ id, label, reason }) => ({ id, label, reason, state: "declared_not_modeled" as const })) });
  const alternatives = native.routes.map((route, i): AlternativeReview => {
    const base = { id: route.id, declaredPlanLength: route.declaredPlanLength, minimumObservedMargin: null, closest: null, ...declared(i) } as const;
    if (route.state !== "endpoints_in_named_zones") return { ...base, state: "directed_endpoints_unresolved" };
    if (!region) return { ...base, state: "corridor_unread" };
    const loops = [region.outline, ...region.holes].map((loop) => loop.map(point));
    const path = route.path.map(point);
    if (path.some((p) => !pointInPolygon(p, loops[0]!, 0) || loops.slice(1).some((hole) => pointInPolygon(p, hole, 0)))) {
      return { ...base, state: "contacts_or_exits_boundary" };
    }
    let distance = Number.POSITIVE_INFINITY;
    let closest: Boundary | null = null;
    // In a plane, disjoint segments attain their minimum at an endpoint of one
    // of the two, including parallel segments. Proper intersections have zero margin.
    for (const [leg, a] of path.slice(0, -1).entries()) {
      const b = path[leg + 1]!;
      for (const [ring, boundary] of loops.entries()) for (const [edge, c] of boundary.entries()) {
        const d = next(boundary, edge);
        const here = segmentsCross(a, b, c, d) ? 0 : Math.min(
          outlineGeometry.distanceToOutline(a, [c, d]), outlineGeometry.distanceToOutline(b, [c, d]),
          outlineGeometry.distanceToOutline(c, [a, b]), outlineGeometry.distanceToOutline(d, [a, b]));
        if (here < distance) {
          distance = here;
          closest = { leg: leg + 1, edge: edge + 1, boundary: ring ? "hole" : "outline", ...(ring ? { hole: ring } : {}) };
        }
      }
    }
    const state = distance === 0 ? "contacts_or_exits_boundary" : distance < minimum.value ? "below_edge_margin" : "meets_edge_margin";
    return { ...base, state, minimumObservedMargin: mm(distance), closest };
  });
  return { schema: "material-flow-alternatives/1", purpose: "directed_plan_geometry_only", snapshot: native.snapshot,
    direction: input.direction, corridorZoneId: input.corridorZoneId, assumption: input.assumption,
    minimumEdgeMargin: minimum, alternatives,
    cycleAssumptions: (input.cycleAssumptions ?? []).map(({ id, statement }) => ({ id, statement, state: "declared_not_evaluated" as const })),
    notEvaluated: ["throughput", "swept_path", "safety"] };
}
