// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { PlanWallConfidence } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import type { DoorSpec, PlanPoint, WallSpec, WindowSpec } from "./kit-building";

/**
 * building.placePlanRead (#5286 slice 2): the walls, doors and windows of one plan read placed on a level, in one run
 * whose edits are previewed and applied only after the person approves them, like every script.
 *
 * It only places what the read stands behind. A wall is placed when its confidence is accepted (paired and gap_closed
 * by default). A door or window is hosted on the wall the read found it in, at the read's station, with the door's
 * hinge and swing side. Everything else goes in `skipped` with its read id and a reason in words: a wall whose kind
 * is not accepted or not known, a wall with no length or thickness, an opening on no wall or on a wall that was not
 * placed, one that runs past its wall's end, and one that overlaps an opening already placed on the same wall.
 *
 * Prior art: turning a read floor plan into a model in a fixed order, walls first and their openings after (Deng et al.,
 * "BIMgent", arXiv:2506.07217). That work drives a modelling application's screen. This places the read with kit edits
 * and the person's approval instead. It was designed from the paper's description; no code was used.
 */

/** The wall confidences `documents.readPlan` reports. */
const KNOWN_WALL_KINDS = ["paired", "gap_closed", "single_face", "layer_only"] as const;
const DEFAULT_ACCEPT = ["paired", "gap_closed"] as const;
/** A wall shorter than this, or an opening closer than this to overlapping, is treated as touching. */
const TOUCH_MM = 0.5;

export interface PlacePlanReadSpec {
  /** The level to place on, by id or name. Default: the read's own level (`levelId` on a `documents.readPlan` report or a `readPlanSet` level). */
  readonly level?: string;
  /** Which wall confidences to place. Default `["paired", "gap_closed"]`. A one-line wall (`single_face`, `layer_only`) has an assumed thickness. */
  readonly accept?: readonly PlanWallConfidence[];
  /** A wall type for every placed wall. Its thickness is used, not the read's. Without it, each wall takes the thickness read. */
  readonly wallType?: string;
  /** Wall height. Default `building.wall`'s. */
  readonly height?: Measure;
  /** A door type for every placed door. */
  readonly doorType?: string;
  /** Door height. Default the door type's, else `building.door`'s. */
  readonly doorHeight?: Measure;
  /** A window type for every placed window. */
  readonly windowType?: string;
  /** Window height. Default the window type's, else `building.window`'s. */
  readonly windowHeight?: Measure;
  /** Window sill above the wall's base. Default the window type's, else `building.window`'s. */
  readonly windowSill?: Measure;
}

/** What `building.placePlanRead` reads from a plan read: a `documents.readPlan` report and a read built by hand both fit. */
export interface PlanReadToPlace {
  readonly walls: readonly {
    readonly id: string; readonly start: { readonly x: number; readonly y: number }; readonly end: { readonly x: number; readonly y: number };
    readonly thicknessMm: number; readonly confidence: string;
  }[];
  readonly doors?: readonly {
    readonly id: string; readonly wallIndex: number | null; readonly alongMm: number | null; readonly widthMm: number;
    readonly hingeSide?: string | null; readonly swingSide?: number | null;
  }[];
  readonly windows?: readonly { readonly id: string; readonly wallIndex: number; readonly alongMm: number; readonly widthMm: number }[];
  /** The level the drawing is linked to, as `documents.readPlan` reports it. */
  readonly levelId?: string;
}

/** One level of `documents.readPlanSet`. */
export interface PlanSetLevelToPlace {
  readonly levelId: string;
  readonly plan: PlanReadToPlace;
}

/** One read item placed: its id in the read (`W1`, `D1`, `WIN1`) and the element made. */
export interface PlacedPlanReadItem {
  readonly readId: string;
  readonly id: string;
}

/** One read item not placed, and why. */
export interface SkippedPlanReadItem {
  readonly readId: string;
  readonly kind: "wall" | "door" | "window";
  readonly reason: string;
}

export interface PlacedPlanRead {
  /** The level id placed on. */
  readonly level: string;
  readonly walls: readonly (PlacedPlanReadItem & { readonly confidence: string })[];
  /** Each door with the wall it is hosted on. */
  readonly doors: readonly (PlacedPlanReadItem & { readonly wall: string })[];
  readonly windows: readonly (PlacedPlanReadItem & { readonly wall: string })[];
  /** Everything in the read that was not placed, in read order: walls, then doors, then windows. */
  readonly skipped: readonly SkippedPlanReadItem[];
}

/** The kit calls that make the elements, passed in so this file needs no runtime import of `building`. */
export interface PlanReadMakers {
  readonly wall: (ctx: ScriptContext, spec: WallSpec) => string;
  readonly door: (ctx: ScriptContext, spec: DoorSpec) => string;
  readonly window: (ctx: ScriptContext, spec: WindowSpec) => string;
}

const PLACE_PLAN_READ_OPTIONS = knownOptionKeys<PlacePlanReadSpec>({
  level: true, accept: true, wallType: true, height: true, doorType: true, doorHeight: true, windowType: true, windowHeight: true, windowSill: true,
});

// The read may be a documents.readPlan report, one readPlanSet level, or built by hand, so its shape is checked here.
// Kinds and sides are plain strings: a newer read's new kind is skipped in words, not refused.
const pointSchema = z.looseObject({ x: z.number(), y: z.number() });
const wallSchema = z.looseObject({
  id: z.string(), start: pointSchema, end: pointSchema, thicknessMm: z.number(), confidence: z.string(),
});
const doorSchema = z.looseObject({
  id: z.string(), wallIndex: z.number().int().nullable(), alongMm: z.number().nullable(), widthMm: z.number(),
  hingeSide: z.string().nullable().optional(), swingSide: z.number().nullable().optional(),
});
const windowSchema = z.looseObject({ id: z.string(), wallIndex: z.number().int(), alongMm: z.number(), widthMm: z.number() });
const planSchema = z.looseObject({
  walls: z.array(wallSchema),
  doors: z.array(doorSchema).optional(),
  windows: z.array(windowSchema).optional(),
  levelId: z.string().optional(),
});
const setLevelSchema = z.looseObject({ levelId: z.string(), plan: planSchema });

type ReadWall = z.infer<typeof wallSchema>;

function refuseRead(error: z.ZodError): never {
  const issue = error.issues[0];
  const at = issue?.path.length ? issue.path.join(".") : "the read";
  throw new ScriptRunError(`building.placePlanRead: give a documents.readPlan report, a readPlanSet level, or a read with walls, doors and windows. ${at}: ${issue?.message ?? "not a plan read"}.`);
}

function readOf(read: unknown): { readonly plan: z.infer<typeof planSchema>; readonly levelId: string | undefined } {
  // One readPlanSet level carries its read in `plan`; a readPlan report or a hand-built read carries `walls` itself.
  if (typeof read === "object" && read !== null && "plan" in read && !("walls" in read)) {
    const level = setLevelSchema.safeParse(read);
    if (!level.success) refuseRead(level.error);
    return { plan: level.data.plan, levelId: level.data.levelId };
  }
  const plan = planSchema.safeParse(read);
  if (!plan.success) refuseRead(plan.error);
  return { plan: plan.data, levelId: plan.data.levelId };
}

const mmOf = (n: number) => measure("length", Math.round(n * 1000) / 1000, "mm");
const lengthOf = (w: ReadWall) => Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y);

function acceptedKinds(accept: readonly string[] | undefined): ReadonlySet<string> {
  if (accept === undefined) return new Set(DEFAULT_ACCEPT);
  const kinds = z.array(z.string()).min(1).safeParse(accept);
  if (!kinds.success) throw new ScriptRunError(`building.placePlanRead: accept lists the wall kinds to place, at least one of ${KNOWN_WALL_KINDS.join(", ")}.`);
  const unknown = kinds.data.find((kind) => !(KNOWN_WALL_KINDS as readonly string[]).includes(kind));
  if (unknown !== undefined) throw new ScriptRunError(`building.placePlanRead: accept has "${unknown}", which is no wall kind a plan read gives. Use ${KNOWN_WALL_KINDS.join(", ")}.`);
  return new Set(kinds.data);
}

/** Why a wall is not placed, or null to place it. */
function wallSkip(w: ReadWall, accept: ReadonlySet<string>, typed: boolean): string | null {
  if (!(KNOWN_WALL_KINDS as readonly string[]).includes(w.confidence)) return `unknown kind "${w.confidence}": check it, and place it with building.wall if it is a wall`;
  if (!accept.has(w.confidence)) return `${w.confidence} is not accepted: add it to accept to place it`;
  if (lengthOf(w) < TOUCH_MM) return "zero length: both ends are the same point";
  if (!typed && !(w.thicknessMm > 0)) return "no thickness read: give a wallType";
  return null;
}

interface Host { readonly id: string; readonly lengthMm: number; readonly taken: { readonly readId: string; readonly from: number; readonly to: number }[] }

/** Why an opening cannot go on its host, or null when it fits. Records the span it takes when it fits. */
function hostSkip(host: Host, readId: string, alongMm: number, widthMm: number, wallReadId: string): string | null {
  if (!(widthMm > 0)) return "no width read";
  const from = alongMm - widthMm / 2;
  const to = alongMm + widthMm / 2;
  if (from < -TOUCH_MM || to > host.lengthMm + TOUCH_MM) return `runs past the end of wall ${wallReadId}`;
  const other = host.taken.find((t) => from < t.to - TOUCH_MM && to > t.from + TOUCH_MM);
  if (other) return `overlaps ${other.readId} on wall ${wallReadId}`;
  host.taken.push({ readId, from, to });
  return null;
}

export function placePlanRead(ctx: ScriptContext, read: PlanReadToPlace | PlanSetLevelToPlace, spec: PlacePlanReadSpec, make: PlanReadMakers): PlacedPlanRead {
  if (spec === null || typeof spec !== "object") throw new ScriptRunError("building.placePlanRead: give options, at least {} (the read's own level) or { level }.");
  assertKnownOptions(spec, PLACE_PLAN_READ_OPTIONS, "building.placePlanRead");
  const { plan, levelId } = readOf(read);
  const given = spec.level ?? levelId;
  if (given === undefined) throw new ScriptRunError("building.placePlanRead: this read names no level. Give { level }.");
  const level = levelOf(ctx, given);
  const accept = acceptedKinds(spec.accept);
  const typed = spec.wallType !== undefined;

  const skipped: SkippedPlanReadItem[] = [];
  const walls: (PlacedPlanReadItem & { readonly confidence: string })[] = [];
  const hosts: (Host | string)[] = [];
  for (const w of plan.walls) {
    const why = wallSkip(w, accept, typed);
    if (why) {
      skipped.push({ readId: w.id, kind: "wall", reason: why });
      hosts.push(why);
      continue;
    }
    const from: PlanPoint = { x: mmOf(w.start.x), y: mmOf(w.start.y) };
    const to: PlanPoint = { x: mmOf(w.end.x), y: mmOf(w.end.y) };
    const id = make.wall(ctx, {
      level, from, to,
      ...(typed ? { typeId: spec.wallType } : { thickness: mmOf(w.thicknessMm) }),
      ...(spec.height ? { height: spec.height } : {}),
    });
    walls.push({ readId: w.id, id, confidence: w.confidence });
    hosts.push({ id, lengthMm: lengthOf(w), taken: [] });
  }

  /** The placed wall an opening goes on, with the span it takes recorded, or why it can't go there. */
  const hostFor = (readId: string, index: number | null, alongMm: number | null, widthMm: number): Host | string => {
    if (index === null || alongMm === null) return "on no wall in the read";
    const wall = plan.walls[index];
    const host = hosts[index];
    if (!wall || host === undefined) return `on wall ${index}, which the read does not have`;
    if (typeof host === "string") return `its wall ${wall.id} was not placed (${host.split(":")[0]})`;
    return hostSkip(host, readId, alongMm, widthMm, wall.id) ?? host;
  };

  const doors: (PlacedPlanReadItem & { readonly wall: string })[] = [];
  for (const d of plan.doors ?? []) {
    const host = hostFor(d.id, d.wallIndex, d.alongMm, d.widthMm);
    if (typeof host === "string" || d.alongMm === null) {
      skipped.push({ readId: d.id, kind: "door", reason: typeof host === "string" ? host : "on no wall in the read" });
      continue;
    }
    const id = make.door(ctx, {
      wall: host.id, along: mmOf(d.alongMm), width: mmOf(d.widthMm),
      ...(d.hingeSide === "left" || d.hingeSide === "right" ? { hinge: d.hingeSide } : {}),
      ...(d.swingSide === 1 || d.swingSide === -1 ? { side: d.swingSide } : {}),
      ...(spec.doorType ? { typeId: spec.doorType } : {}),
      ...(spec.doorHeight ? { height: spec.doorHeight } : {}),
    });
    doors.push({ readId: d.id, id, wall: host.id });
  }

  const windows: (PlacedPlanReadItem & { readonly wall: string })[] = [];
  for (const win of plan.windows ?? []) {
    const host = hostFor(win.id, win.wallIndex, win.alongMm, win.widthMm);
    if (typeof host === "string") {
      skipped.push({ readId: win.id, kind: "window", reason: host });
      continue;
    }
    const id = make.window(ctx, {
      wall: host.id, along: mmOf(win.alongMm), width: mmOf(win.widthMm),
      ...(spec.windowType ? { typeId: spec.windowType } : {}),
      ...(spec.windowHeight ? { height: spec.windowHeight } : {}),
      ...(spec.windowSill ? { sill: spec.windowSill } : {}),
    });
    windows.push({ readId: win.id, id, wall: host.id });
  }

  return { level, walls, doors, windows, skipped };
}
