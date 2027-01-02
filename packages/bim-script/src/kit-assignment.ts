// SPDX-License-Identifier: Apache-2.0
import { connectIntoCompatibility, connectedRunCandidate, partNode, MAX_CONNECT_INTO_SOURCES, isReadonlyArray, nearestFirstAssignment, solveAssignment, type AssignmentSolution } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { onWorking } from "./working";

/**
 * `routes.proposeAssignment` and `mechanical.proposeTerminalFeeds` (#5289):
 * which source serves which target at least total cost, each source taking
 * up to its capacity, solved by the kernel's `solveAssignment`. Both only
 * propose. Nothing is staged: the caller applies the pairs with the usual
 * kit call (`mechanical.connectDiffusers`, `electrical.moveToCircuit`).
 */

/** A source or target. `at` is needed for a distance cost, not for a matrix. */
export interface AssignmentSite {
  readonly id: string;
  readonly at?: PlanPoint;
  /** Sources only: how many targets it may serve. Overrides `capacity` in the options. */
  readonly capacity?: number;
}

export type AssignmentCost =
  | "euclidean"
  | "rectilinear"
  /** `matrix[s][t]`: source s serving target t, a number of 0 or more; null or Infinity forbids the pair. */
  | { readonly matrix: readonly (readonly (number | null)[])[] };

export interface ProposeAssignmentOptions {
  /** Straight-line plan distance (`"euclidean"`, the default), square-run plan distance (`"rectilinear"`, |dx| + |dy|) or your own matrix. */
  readonly cost?: AssignmentCost;
  /** Distance costs only: a pair farther apart than this is not made. */
  readonly maxDistance?: Measure;
  /** Targets each source may serve, unless the source says otherwise. Default 1. */
  readonly capacity?: number;
  /** Pairs that may not be made, by id. */
  readonly forbid?: readonly { readonly source: string; readonly target: string }[];
}

/** Why a target was left out. */
export type UnassignedReason = "over_max_distance" | "forbidden" | "other_level" | "capacity" | "incompatible" | "already_connected";

export interface AssignmentPair {
  readonly source: string;
  readonly target: string;
  /** The pair's cost: millimetres for a distance cost, your units for a matrix. */
  readonly cost: number;
  /** The distance, for a distance cost; null for a matrix. */
  readonly length: Measure | null;
}

export interface UnassignedTarget {
  readonly target: string;
  readonly reason: UnassignedReason;
  readonly message: string;
}

export interface AssignmentProposal {
  /** One per target served, in target order. */
  readonly pairs: readonly AssignmentPair[];
  /** Every source in the order given, with the targets it serves in target order (empty when none). */
  readonly bySource: readonly { readonly source: string; readonly targets: readonly string[] }[];
  readonly unassigned: readonly UnassignedTarget[];
  /** Summed pair cost (millimetres for a distance cost). */
  readonly totalCost: number;
  /** Summed pair distance; null for a matrix. */
  readonly totalLength: Measure | null;
  /** The answer when each target in turn takes the nearest source with room, for comparison. */
  readonly nearestFirst: { readonly assigned: number; readonly totalCost: number; readonly totalLength: Measure | null; readonly pairs: readonly AssignmentPair[] };
  readonly message: string;
}

const SITE_OPTIONS = knownOptionKeys<AssignmentSite>({ id: true, at: true, capacity: true });
const POINT_OPTIONS = knownOptionKeys<PlanPoint>({ x: true, y: true });
const ASSIGN_OPTIONS = knownOptionKeys<ProposeAssignmentOptions>({ cost: true, maxDistance: true, capacity: true, forbid: true });
const FORBID_OPTIONS = knownOptionKeys<NonNullable<ProposeAssignmentOptions["forbid"]>[number]>({ source: true, target: true });

const mmLength = (mm: number): Measure => measure("length", Math.round(mm * 10) / 10, "mm");

function lengthMm(m: unknown, what: string): number {
  const v = m as Measure | undefined;
  if (!v || typeof v !== "object" || v.kind !== "length") throw new ScriptRunError(`${what} is a length, like units.mm(300).`);
  const mm = measureIn(v, "mm");
  if (!Number.isFinite(mm)) throw new ScriptRunError(`${what} must be a finite length.`);
  return mm;
}

function capacityOf(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new ScriptRunError(`${what} is ${String(value)}. Give a whole number of 0 or more.`);
  }
  return value;
}

function uniqueIds(items: readonly { readonly id: string }[], what: string, helper: string): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item?.id !== "string" || item.id === "") throw new ScriptRunError(`${helper}: every ${what} needs an id.`);
    if (seen.has(item.id)) throw new ScriptRunError(`${helper}: ${what} ${item.id} is given twice.`);
    seen.add(item.id);
  }
}

/** One cell before solving: its cost, or why the pair may not be made. */
type Cell = { readonly cost: number } | { readonly why: Exclude<UnassignedReason, "capacity">; readonly cost?: number };

interface Solved {
  readonly solution: AssignmentSolution;
  readonly nearest: AssignmentSolution;
  readonly unassigned: readonly UnassignedTarget[];
}

const REASON_WORDS: Record<Exclude<UnassignedReason, "capacity">, string> = {
  over_max_distance: "no source within maxDistance may serve it",
  forbidden: "every pair with it is forbidden",
  incompatible: "no feed accepts its connector and system",
  already_connected: "the connector is already joined, but the read does not identify one of the listed feeds",
  other_level: "no source is on its level",
};

/** Solve a grid of cells, and say why each target left out was left out. */
function solveCells(
  cells: readonly (readonly Cell[])[],
  capacity: readonly number[],
  targetIds: readonly string[],
  helper: string,
  existing = new Map<number, number | null>(),
): Solved {
  const cost = cells.map((row) => row.map((cell) => ("why" in cell ? Infinity : cell.cost)));
  let solution: AssignmentSolution;
  let nearest: AssignmentSolution;
  try {
    const room = [...capacity];
    for (const s of existing.values()) if (s !== null) {
      const remaining = (room[s] ?? 0) - 1;
      room[s] = remaining;
      if (remaining < 0) throw new RangeError("Existing terminal connections exceed the stated feed capacity.");
    }
    const open = targetIds.flatMap((_, t) => existing.has(t) ? [] : [t]);
    const pending = solveAssignment(existing.size ? cost.map((row) => open.map((t) => row[t] ?? Infinity)) : cost, { capacity: room });
    let k = 0;
    const sourceOf = targetIds.map((_, t) => existing.has(t) ? existing.get(t) ?? null : pending.sourceOf[k++] ?? null);
    const total = sourceOf.reduce<number>((sum, s, t) => sum + (s === null ? 0 : cost[s]?.[t] ?? 0), 0);
    solution = { sourceOf, assigned: sourceOf.filter((s) => s !== null).length, total };
    nearest = nearestFirstAssignment(cost, { capacity });
  } catch (error) {
    throw new ScriptRunError(`${helper}: ${error instanceof Error ? error.message.replace(/^\w+: /, "") : String(error)}`);
  }
  const unassigned: UnassignedTarget[] = [];
  targetIds.forEach((target, t) => {
    if (solution.sourceOf[t] !== null) return;
    if (existing.has(t)) {
      unassigned.push({ target, reason: "already_connected", message: `${target}: ${REASON_WORDS.already_connected}.` });
      return;
    }
    if (cells.length === 0) {
      unassigned.push({ target, reason: "capacity", message: `${target}: no sources were supplied.` });
      return;
    }
    const column = cells.map((row) => row[t]);
    if (column.some((cell) => cell && !("why" in cell))) {
      unassigned.push({ target, reason: "capacity", message: `${target}: every source allowed to serve it is full.` });
      return;
    }
    // The reason a person can act on first: a longer reach, then a forbidden pair, then the level.
    const reasons = new Set(column.flatMap((cell) => (cell && "why" in cell ? [cell.why] : [])));
    const reason = reasons.has("over_max_distance") ? "over_max_distance" : reasons.has("forbidden") ? "forbidden" : reasons.has("incompatible") ? "incompatible" : "other_level";
    unassigned.push({ target, reason, message: `${target}: ${REASON_WORDS[reason]}.` });
  });
  return { solution, nearest, unassigned };
}

function sumLength(solution: AssignmentSolution, cells: readonly (readonly Cell[])[], distance: boolean): Measure | null {
  if (!distance) return null;
  let mm = 0;
  solution.sourceOf.forEach((s, t) => {
    const cell = s === null ? undefined : cells[s]?.[t];
    if (cell && !("why" in cell)) mm += cell.cost;
  });
  return mmLength(mm);
}

function planDistance(a: { x: number; y: number }, b: { x: number; y: number }, kind: "euclidean" | "rectilinear"): number {
  const dx = Math.abs(a.x - b.x);
  const dy = Math.abs(a.y - b.y);
  return kind === "rectilinear" ? dx + dy : Math.hypot(dx, dy);
}

export function proposeAssignment(
  sources: readonly AssignmentSite[],
  targets: readonly AssignmentSite[],
  options: ProposeAssignmentOptions = {},
): AssignmentProposal {
  const helper = "routes.proposeAssignment";
  if (!isReadonlyArray(sources) || !isReadonlyArray(targets)) throw new ScriptRunError(`${helper} takes a list of sources and a list of targets.`);
  assertKnownOptions(options, ASSIGN_OPTIONS, helper);
  [...sources, ...targets].forEach((site, i) => assertKnownOptions(site, SITE_OPTIONS, `${helper} site ${i}`));
  uniqueIds(sources, "source", helper);
  uniqueIds(targets, "target", helper);
  targets.forEach((t) => {
    if (t.capacity !== undefined) throw new ScriptRunError(`${helper}: capacity belongs on a source; target ${t.id} has one.`);
  });

  const cost = options.cost ?? "euclidean";
  const distance = cost === "euclidean" || cost === "rectilinear";
  if (!distance && (typeof cost !== "object" || !isReadonlyArray(cost?.matrix))) {
    throw new ScriptRunError(`${helper}: cost is "euclidean", "rectilinear" or { matrix }.`);
  }
  if (!distance && options.maxDistance !== undefined) {
    throw new ScriptRunError(`${helper}: maxDistance applies to a distance cost. With a matrix, put null in the pairs to leave out.`);
  }
  const maxMm = options.maxDistance === undefined ? Infinity : lengthMm(options.maxDistance, `${helper} maxDistance`);
  if (maxMm < 0) throw new ScriptRunError(`${helper}: maxDistance must be 0 or more.`);
  const defaultCapacity = options.capacity === undefined ? 1 : capacityOf(options.capacity, `${helper} capacity`);
  const capacity = sources.map((s) => (s.capacity === undefined ? defaultCapacity : capacityOf(s.capacity, `${helper} capacity of ${s.id}`)));

  const sourceIndex = new Map(sources.map((s, i) => [s.id, i] as const));
  const targetIndex = new Map(targets.map((t, i) => [t.id, i] as const));
  const forbidden = new Set<string>();
  (options.forbid ?? []).forEach((pair, i) => {
    assertKnownOptions(pair, FORBID_OPTIONS, `${helper} forbid[${i}]`);
    const s = sourceIndex.get(pair?.source);
    const t = targetIndex.get(pair?.target);
    if (s === undefined) throw new ScriptRunError(`${helper}: forbid[${i}] names source ${String(pair?.source)}, which is not in the list.`);
    if (t === undefined) throw new ScriptRunError(`${helper}: forbid[${i}] names target ${String(pair?.target)}, which is not in the list.`);
    forbidden.add(`${s}:${t}`);
  });

  let cells: Cell[][];
  if (distance) {
    const plan = (site: AssignmentSite, what: string) => {
      if (!site.at) throw new ScriptRunError(`${helper}: ${what} ${site.id} needs \`at\` for a distance cost.`);
      assertKnownOptions(site.at, POINT_OPTIONS, `${helper} ${what} ${site.id} at`);
      return { x: lengthMm(site.at.x, `${what} ${site.id} x`), y: lengthMm(site.at.y, `${what} ${site.id} y`) };
    };
    const sp = sources.map((s) => plan(s, "source"));
    const tp = targets.map((t) => plan(t, "target"));
    cells = sp.map((a, s) => tp.map((b, t): Cell => {
      if (forbidden.has(`${s}:${t}`)) return { why: "forbidden" };
      const d = planDistance(a, b, cost);
      return d > maxMm ? { why: "over_max_distance", cost: d } : { cost: d };
    }));
  } else {
    const matrix = cost.matrix;
    if (matrix.length !== sources.length) throw new ScriptRunError(`${helper}: the matrix needs one row per source (${sources.length}); it has ${matrix.length}.`);
    cells = matrix.map((row, s) => {
      if (!isReadonlyArray(row) || row.length !== targets.length) {
        throw new ScriptRunError(`${helper}: matrix row ${s} needs one entry per target (${targets.length}).`);
      }
      return row.map((c, t): Cell => {
        if (c === null || c === Infinity || forbidden.has(`${s}:${t}`)) return { why: "forbidden" };
        if (typeof c !== "number" || !Number.isFinite(c) || c < 0) throw new ScriptRunError(`${helper}: matrix[${s}][${t}] is ${String(c)}. Give a number of 0 or more, or null to forbid the pair.`);
        return { cost: c };
      });
    });
  }

  const { solution, nearest, unassigned } = solveCells(cells, capacity, targets.map((t) => t.id), helper);
  return proposal(solution, nearest, unassigned, cells, sources.map((s) => s.id), targets.map((t) => t.id), distance);
}

function proposal(
  solution: AssignmentSolution,
  nearest: AssignmentSolution,
  unassigned: readonly UnassignedTarget[],
  cells: readonly (readonly Cell[])[],
  sourceIds: readonly string[],
  targetIds: readonly string[],
  distance: boolean,
): AssignmentProposal {
  const pairsOf = (answer: AssignmentSolution): AssignmentPair[] => answer.sourceOf.flatMap((s, t) => {
    if (s === null) return [];
    const cell = cells[s]?.[t];
    const c = cell && !("why" in cell) ? cell.cost : 0;
    return [{ source: sourceIds[s] ?? "", target: targetIds[t] ?? "", cost: c, length: distance ? mmLength(c) : null }];
  });
  const pairs = pairsOf(solution);
  const bySource = sourceIds.map((source) => ({ source, targets: pairs.filter((p) => p.source === source).map((p) => p.target) }));
  const totalLength = sumLength(solution, cells, distance);
  const nearestLength = sumLength(nearest, cells, distance);
  const amount = (total: number, length: Measure | null) => (length ? `${(measureIn(length, "m")).toFixed(2)} m` : String(Number(total.toFixed(3))));
  const differs = nearest.assigned !== solution.assigned || Math.abs(nearest.total - solution.total) > 1e-6;
  const message = [
    `Served ${solution.assigned} of ${targetIds.length} targets for ${amount(solution.total, totalLength)} in total.`,
    differs
      ? `Nearest-first would serve ${nearest.assigned} for ${amount(nearest.total, nearestLength)}.`
      : "Nearest-first gives the same total here.",
    unassigned.length ? `${unassigned.length} left out: ${unassigned.map((u) => u.reason).join(", ")}.` : "",
    "A proposal only: nothing is drawn or connected.",
  ].filter(Boolean).join(" ");
  return {
    pairs, bySource, unassigned,
    totalCost: solution.total, totalLength,
    nearestFirst: { assigned: nearest.assigned, totalCost: nearest.total, totalLength: nearestLength, pairs: pairsOf(nearest) },
    message,
  };
}

// ---------------------------------------------------------------------------
// mechanical.proposeTerminalFeeds

export interface TerminalFeedsSpec {
  /** Air terminal parts: ids, or `{ id, cfm?, port? }`. `cfm` and `port` pass through to `apply`. */
  readonly terminals: readonly (string | { readonly id: string; readonly cfm?: number; readonly port?: string })[];
  /** Duct segments a terminal may branch from: the run leaving each VAV box, or a trunk's end segment. Ids, or `{ segment, capacity? }`. */
  readonly feeds: readonly (string | { readonly segment: string; readonly capacity?: number })[];
  /** Terminals each feed may take, unless the feed says otherwise. Absent: no limit. */
  readonly capacity?: number;
  /** Plan distance from the terminal to the nearest point of the segment: `"rectilinear"` (|dx| + |dy|, the default: duct runs square) or `"euclidean"`. */
  readonly cost?: "euclidean" | "rectilinear";
  /** A terminal farther than this from a feed is not given that feed. */
  readonly maxDistance?: Measure;
}

export interface TerminalFeedPair {
  readonly terminal: string;
  readonly feed: string;
  readonly distance: Measure;
  /** The terminal's connector is joined already; `connectDiffusers` skips it. */
  readonly connected: boolean;
}

export interface TerminalFeedsProposal {
  /** One per terminal given a feed, in terminal order. */
  readonly pairs: readonly TerminalFeedPair[];
  /** Every feed in the order given, with its terminals and their summed `cfm` (null when any has none). */
  readonly feeds: readonly { readonly feed: string; readonly terminals: readonly string[]; readonly cfm: number | null }[];
  readonly unassigned: readonly { readonly terminal: string; readonly reason: UnassignedReason; readonly message: string }[];
  readonly total: Measure;
  /** Each terminal in turn taking the nearest feed with room, for comparison. */
  readonly nearestFirst: { readonly assigned: number; readonly total: Measure; readonly pairs: readonly { readonly terminal: string; readonly feed: string; readonly distance: Measure }[] };
  /** Open connectors only, batched per feed up to the kernel connection limit. */
  readonly apply: readonly { readonly from: readonly { readonly elementId: string; readonly port?: string; readonly cfm?: number }[]; readonly into: string }[];
  readonly message: string;
}

const FEEDS_OPTIONS = knownOptionKeys<TerminalFeedsSpec>({ terminals: true, feeds: true, capacity: true, cost: true, maxDistance: true });
const FEED_TERMINAL_OPTIONS = knownOptionKeys<Exclude<TerminalFeedsSpec["terminals"][number], string>>({ id: true, cfm: true, port: true });
const FEED_OPTIONS = knownOptionKeys<Exclude<TerminalFeedsSpec["feeds"][number], string>>({ segment: true, capacity: true });

/** Plan distance from a point to a straight segment's nearest point. */
function toSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }, kind: "euclidean" | "rectilinear"): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const at = (t: number) => planDistance(p, { x: a.x + t * dx, y: a.y + t * dy }, kind);
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return at(0);
  if (kind === "euclidean") return at(Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)));
  // |dx| + |dy| along the segment is convex and piecewise linear: least at an end or where one term is zero.
  const ts = [0, 1];
  if (dx !== 0) ts.push((p.x - a.x) / dx);
  if (dy !== 0) ts.push((p.y - a.y) / dy);
  return Math.min(...ts.filter((t) => t >= 0 && t <= 1).map(at));
}

export function proposeTerminalFeeds(ctx: ScriptContext, spec: TerminalFeedsSpec): TerminalFeedsProposal {
  const helper = "mechanical.proposeTerminalFeeds";
  assertKnownOptions(spec, FEEDS_OPTIONS, helper);
  if (!isReadonlyArray(spec?.terminals) || spec.terminals.length === 0) throw new ScriptRunError(`${helper} needs at least one terminal.`);
  if (!isReadonlyArray(spec.feeds) || spec.feeds.length === 0) throw new ScriptRunError(`${helper} needs at least one feed segment.`);
  const kind = spec.cost ?? "rectilinear";
  if (kind !== "euclidean" && kind !== "rectilinear") throw new ScriptRunError(`${helper}: cost is "rectilinear" or "euclidean".`);
  const maxMm = spec.maxDistance === undefined ? Infinity : lengthMm(spec.maxDistance, `${helper} maxDistance`);
  if (maxMm < 0) throw new ScriptRunError(`${helper}: maxDistance must be 0 or more.`);
  const terminals = spec.terminals.map((entry, i) => {
    if (typeof entry === "string") return { id: entry };
    assertKnownOptions(entry, FEED_TERMINAL_OPTIONS, `${helper} terminals[${i}]`);
    if (entry.cfm !== undefined && (typeof entry.cfm !== "number" || !Number.isFinite(entry.cfm) || entry.cfm < 0)) {
      throw new ScriptRunError(`${helper}: terminal ${entry.id}'s cfm must be 0 or more.`);
    }
    return entry;
  });
  const defaultCapacity = spec.capacity === undefined ? terminals.length : capacityOf(spec.capacity, `${helper} capacity`);
  const feeds = spec.feeds.map((entry, i) => {
    if (typeof entry === "string") return { id: entry, capacity: defaultCapacity };
    assertKnownOptions(entry, FEED_OPTIONS, `${helper} feeds[${i}]`);
    return { id: entry.segment, capacity: entry.capacity === undefined ? defaultCapacity : capacityOf(entry.capacity, `${helper} capacity of ${entry.segment}`) };
  });
  uniqueIds(terminals, "terminal", helper);
  uniqueIds(feeds, "feed", helper);

  const feedIndex = new Map(feeds.map((f, i) => [f.id, i]));
  const candidates = new Set(feedIndex.keys());
  const existing = new Map<number, number | null>();
  const read = onWorking(ctx, helper, (m) => {
    const parts = terminals.map(({ id, port = "neck" }, t) => {
      const el = m.elements[id];
      if (el?.kind !== "part") throw new ScriptRunError(`${helper}: terminal ${id} is not a placed part. Read part (and run_segment) in the script's reads.`);
      if (el.links?.[port]) {
        const feed = connectedRunCandidate(m.elements, partNode(id, port), candidates);
        existing.set(t, feed === null ? null : feedIndex.get(feed) ?? null);
      }
      return { at: el.position, levelId: el.levelId, compatible: connectIntoCompatibility(m.elements, { elementId: id, port }) };
    });
    const segments = feeds.map(({ id }) => {
      const el = m.elements[id];
      if (el?.kind !== "run_segment") throw new ScriptRunError(`${helper}: feed ${id} is not a run segment. Read run_segment in the script's reads.`);
      if (el.domain !== "duct") throw new ScriptRunError(`${helper}: feed ${id} is ${el.domain}, not duct.`);
      return el;
    });
    return segments.map((seg, s) => parts.map((part, t): Cell => {
      // Existing topology is evidence. Distance and level limits govern only new proposals.
      if (existing.get(t) !== s) {
        if (part.levelId !== seg.levelId) return { why: "other_level" };
        if (!part.compatible(seg)) return { why: "incompatible" };
      }
      const d = toSegment(part.at, seg.start, seg.end, kind);
      return d > maxMm && existing.get(t) !== s ? { why: "over_max_distance", cost: d } : { cost: d };
    }));
  });

  const cells = read;
  const feedIds = feeds.map((f) => f.id);
  const terminalIds = terminals.map((t) => t.id);
  const { solution, nearest, unassigned } = solveCells(cells, feeds.map((f) => f.capacity), terminalIds, helper, existing);
  const base = proposal(solution, nearest, unassigned, cells, feedIds, terminalIds, true);

  const byId = new Map(terminals.map((t) => [t.id, t] as const));
  const connected = new Set([...existing.keys()].map((t) => terminalIds[t]));
  const pairs = base.pairs.map((p): TerminalFeedPair => ({
    terminal: p.target, feed: p.source, distance: p.length ?? mmLength(p.cost),
    connected: connected.has(p.target),
  }));
  const feedRows = base.bySource.map(({ source, targets }) => {
    const flows = targets.map((t) => byId.get(t)?.cfm);
    return { feed: source, terminals: targets, cfm: flows.length && flows.every((f) => f !== undefined) ? flows.reduce<number>((a, f) => a + (f ?? 0), 0) : null };
  });
  const apply: TerminalFeedsProposal["apply"][number][] = [];
  for (const { source, targets } of base.bySource) {
    const from = targets.filter((t) => !connected.has(t)).map((t) => {
      const entry = byId.get(t);
      return { elementId: t, ...(entry?.port !== undefined ? { port: entry.port } : {}), ...(entry?.cfm !== undefined ? { cfm: entry.cfm } : {}) };
    });
    for (let i = 0; i < from.length; i += MAX_CONNECT_INTO_SOURCES) {
      apply.push({ into: source, from: from.slice(i, i + MAX_CONNECT_INTO_SOURCES) });
    }
  }
  return {
    pairs, feeds: feedRows,
    unassigned: base.unassigned.map((u) => ({ terminal: u.target, reason: u.reason, message: u.message })),
    total: base.totalLength ?? mmLength(base.totalCost),
    nearestFirst: {
      assigned: base.nearestFirst.assigned, total: base.nearestFirst.totalLength ?? mmLength(base.nearestFirst.totalCost),
      pairs: base.nearestFirst.pairs.map((p) => ({ terminal: p.target, feed: p.source, distance: p.length ?? mmLength(p.cost) })),
    },
    apply,
    message: base.message.replace(/targets/g, "terminals") + (existing.size ? " Existing connections stay in place. Nearest-first compares a fresh layout." : ""),
  };
}
