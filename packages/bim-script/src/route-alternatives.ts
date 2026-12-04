// SPDX-License-Identifier: Apache-2.0
import { reviewRouteSelection, sameSize, segmentLength3, straightPiece, type Command, type ModelState, type RunSegment, type RunSize } from "@permitzip/bim-kernel";
import { routeAlternativeClearance } from "@permitzip/bim-lint";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { checkScriptOutput } from "./check";
import type { ScriptContext } from "./context";
import { ScriptOutputError } from "./output";
import { onUneditedInput } from "./working";

type Route = Extract<Command, { type: "route_run" }>;
interface Point { readonly x: Measure; readonly y: Measure }
export interface RouteAlternativesInput {
  readonly base: { readonly modelId: string; readonly revision: number };
  readonly level: string;
  readonly system: Route["system"];
  readonly size: RunSize;
  readonly elevation: Measure;
  readonly start: Point;
  readonly end: Point;
  readonly obstacles: readonly string[];
  readonly minimumClearance: Measure;
  readonly choices: readonly { readonly id: string; readonly label: string; readonly via: readonly Point[] }[];
}

const length = (mm: number) => measure("length", mm, "mm");
type Clearance = ReturnType<typeof routeAlternativeClearance>;
interface ChoiceSummary {
  readonly id: string;
  readonly label: string;
  readonly state: "refused" | "continuity_failed" | "blocked" | "unknown" | "feasible";
  readonly reason?: string;
  readonly kernelCode?: string;
  readonly previewFingerprint?: string;
  readonly actual?: {
    readonly members: readonly string[];
    readonly fits: number;
    readonly centreline: Measure;
    readonly straightGeometry: Measure;
    readonly continuity: ReturnType<typeof reviewRouteSelection>["standing"];
  };
  readonly clearance?: Clearance;
}
export type RouteAlternativesResult =
  | { readonly state: "not_checked"; readonly reason: string }
  | {
    readonly state: "compared";
    readonly basis: RouteAlternativesInput["base"];
    readonly minimumClearance: Measure;
    readonly scope: "listed_obstacles_only";
    readonly choices: readonly ChoiceSummary[];
    readonly ranking: readonly string[];
    readonly preferred: string | null;
    readonly equallyRanked: readonly string[];
    readonly nothingApplied: true;
  };

function mm(value: Measure, what: string): number {
  if (value?.kind !== "length") throw new Error(`${what} must use a length measure.`);
  const out = measureIn(value, "mm");
  if (!Number.isFinite(out) || Math.abs(out) > 1e7) throw new Error(`${what} is outside the bounded review range.`);
  return Math.round(out * 1000) / 1000;
}
const point = (p: Point) => ({ x: mm(p.x, "X"), y: mm(p.y, "Y") });
const idOk = (id: unknown): id is string => typeof id === "string" && id.trim() === id && id.length > 0 && id.length <= 200 && !/\p{Cc}/u.test(id);

function proposal(model: ModelState, input: RouteAlternativesInput, choice: RouteAlternativesInput["choices"][number], features: readonly string[], clearanceMm: number): ChoiceSummary {
  const id = choice.id, label = choice.label;
  const refused = (reason: string): ChoiceSummary => ({ id, label, state: "refused", reason });
  let command: Route, preview: ModelState | undefined, touched: readonly string[] = [];
  const start = point(input.start), end = point(input.end), elevationMm = mm(input.elevation, "Path elevation");
  try {
    command = { type: "route_run", idPrefix: id, levelId: input.level, system: input.system, domain: "profile", size: input.size,
      elevationMm, points: [start, ...choice.via.map(point), end] };
    const checked = checkScriptOutput(model, { kind: "edits", label, steps: 1, batches: [{ type: "batch_edits", label, commands: [command] }] },
      { features, pictures: false, onAfterEdits(after, ids) { preview = after; touched = ids; } });
    if (checked.kind !== "edits") return refused("The native planner returned no route preview.");
    const check = checked.batches[0];
    if (!check || !checked.ok || !preview) {
      return { id, label, state: "refused", reason: check?.status === "refused" ? check.message.slice(0, 320) : "The native planner returned no route.",
        ...(check?.status === "refused" && check.kernel_code ? { kernelCode: check.kernel_code } : {}) };
    }
    const planned = preview;
    const pieces = touched.filter((member) => !Object.hasOwn(model.elements, member)).flatMap((member) => {
      const el = planned.elements[member];
      return el && (el.kind === "run_segment" || el.kind === "run_fitting") && el.systemId === command.system.id ? [el] : [];
    });
    const segments = pieces.filter((el): el is RunSegment => el.kind === "run_segment");
    const first = segments.find((segment) => segment.id === `${id}-s1`);
    const last = segments.find((segment) => !segment.links.end);
    const match = (given: RunSegment["start"], wanted: { x: number; y: number }) =>
      Math.abs(given.x - wanted.x) <= 0.001 && Math.abs(given.y - wanted.y) <= 0.001 && Math.abs(given.z - elevationMm) <= 0.001;
    if (!first || !last || pieces.length > 50 || !match(first.start, start) || !match(last.end, end) || segments.some((seg) => !sameSize(seg.size, input.size))) {
      return { id, label, state: "continuity_failed", reason: "The preview did not preserve the agreed endpoints, section and bounded route scope." };
    }
    const members = pieces.map((el) => String(el.id)).sort();
    const continuity = reviewRouteSelection(planned, { system: command.system.id, members,
      expectedOpen: [{ elementId: first.id, port: "start" }, { elementId: last.id, port: "end" }] });
    const actual = { members, fits: pieces.length - segments.length, continuity: continuity.standing,
      centreline: length(segments.reduce((sum, segment) => sum + segmentLength3(segment), 0)),
      straightGeometry: length(segments.reduce((sum, segment) => sum + straightPiece(planned.elements, segment).lengthMm, 0)) };
    const common = { id, label, actual, previewFingerprint: check.fingerprint };
    if (continuity.standing !== "continuous_selection") return { ...common, state: "continuity_failed",
      reason: continuity.issues[0]?.message ?? "The selected graph is incomplete, disconnected or has unexpected open ends." };
    const clearance = routeAlternativeClearance(planned, members, input.obstacles, length(clearanceMm));
    return { ...common, state: clearance.status === "verified_for_selection" ? "feasible" : clearance.status, clearance };
  } catch (error) {
    if (error instanceof ScriptOutputError) return refused("This is not a valid native profile route. Check the command arguments.");
    if (error instanceof Error) return { id, label, state: "unknown", reason: error.message.slice(0, 200) };
    throw error;
  }
}

export function compareRouteAlternatives(ctx: ScriptContext, input: RouteAlternativesInput): RouteAlternativesResult {
  return onUneditedInput(ctx, "routes.comparePreview", (model, slice) => {
    const unknown = (reason: string) => ({ state: "not_checked" as const, reason });
    if (!model || !slice?.complete) return unknown("Compare against one complete authorized saved model before staging any edits.");
    if (input?.base?.modelId !== model.modelId || input?.base?.revision !== model.revision) return unknown("The model or saved revision changed after the alternatives were proposed.");
    if (Object.keys(model.elements).length > 4096) return unknown("Review a complete input with at most 4,096 records.");
    if (!idOk(input.level) || !idOk(input.system?.id) || !idOk(input.system?.kind) || input.size?.shape !== "rect") {
      return unknown("Select one level, profile system and rectangular section shared by all alternatives.");
    }
    if (!Array.isArray(input.obstacles) || input.obstacles.length < 1 || input.obstacles.length > 40 ||
        new Set(input.obstacles).size !== input.obstacles.length || input.obstacles.some((id) => !idOk(id))) {
      return unknown("Choose 1 to 40 distinct obstacle IDs shared by all alternatives.");
    }
    if (!Array.isArray(input.choices) || input.choices.length < 2 || input.choices.length > 6 ||
        new Set(input.choices.map((choice) => choice?.id)).size !== input.choices.length ||
        input.choices.some((choice) => !idOk(choice?.id) || choice.id.length > 80 || !idOk(choice.label) ||
          choice.label.length > 100 || !Array.isArray(choice.via) || choice.via.length > 12)) {
      return unknown("Supply two to six distinct named alternatives, each with at most twelve intermediate points.");
    }
    const declaredObstacles = input.obstacles;
    // An alternative must not back-fill a missing source using a generated route id.
    if (input.choices.some(({ id }) => declaredObstacles.some((obstacle) => obstacle.startsWith(`${id}-`)))) {
      return unknown("Use alternative IDs separate from the named obstacles.");
    }
    let minimumMm: number;
    try { minimumMm = mm(input.minimumClearance, "Minimum clearance"); }
    catch (error) { return unknown(error instanceof Error ? error.message : "Give an explicit minimum clearance."); }
    if (minimumMm < 0 || minimumMm > 10000) return unknown("Give an explicit minimum clearance from 0 to 10,000 mm.");
    let start: ReturnType<typeof point>, end: ReturnType<typeof point>;
    try { start = point(input.start); end = point(input.end); }
    catch (error) { return unknown(error instanceof Error ? error.message : "Give exact shared endpoints."); }
    if (start.x === end.x && start.y === end.y) return unknown("The endpoints must be different.");
    // This accessor also registers what the review read through the script context.
    for (const id of declaredObstacles) ctx.model.find(id);
    const choices = input.choices.map((choice) => proposal(model, input, choice, slice.features, minimumMm));
    const ranked = choices.flatMap((choice) => choice.state === "feasible" && choice.actual ? [{ id: choice.id, ...choice.actual }] : []);
    ranked.sort((a, b) => a.centreline.value - b.centreline.value || a.fits - b.fits || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const best = ranked[0];
    const equallyRanked = best ? ranked.filter((row) => Math.abs(row.centreline.value - best.centreline.value) <= 0.000001 && row.fits === best.fits).map(({ id }) => id) : [];
    return { state: "compared", basis: { modelId: model.modelId, revision: model.revision }, minimumClearance: length(minimumMm),
      scope: "listed_obstacles_only", choices, ranking: ranked.map(({ id }) => id),
      preferred: equallyRanked.length === 1 ? equallyRanked[0]! : null, equallyRanked, nothingApplied: true };
  });
}
