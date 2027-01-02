// SPDX-License-Identifier: Apache-2.0
import { isReadonlyArray } from "../is-readonly-array";

/**
 * Best one-to-one assignment of targets to sources (#5289).
 *
 * `cost[s][t]` is what it costs source `s` to serve target `t`: a finite
 * number of 0 or more, or `Infinity` when `s` may not serve `t` at all.
 * Each source serves at most `capacity[s]` targets (1 by default) and each
 * target is served by at most one source.
 *
 * `solveAssignment` serves as many targets as it can, and among the ways
 * of serving that many, finds one of least total cost. It is the Hungarian
 * method (Kuhn–Munkres) in its shortest-augmenting-path form with row and
 * column potentials, O(r² c) for r ≤ c rows and columns, written from the
 * textbook description. A source with capacity k is k identical slots.
 * A forbidden pair costs more than any whole assignment of allowed pairs,
 * so the solver takes one only when nothing allowed is left, and such a
 * pair is reported as not served. No randomness: the same input gives the
 * same answer, ties going the same way each time.
 *
 * `nearestFirstAssignment` is the comparison: each target in turn takes
 * the cheapest source that still has room.
 */

export interface AssignmentOptions {
  /** How many targets each source may serve, by source index. Whole numbers of 0 or more. Absent: 1 each. */
  readonly capacity?: readonly number[];
}

export interface AssignmentSolution {
  /** For each target, the index of the source serving it, or null when none is. */
  readonly sourceOf: readonly (number | null)[];
  /** How many targets are served. */
  readonly assigned: number;
  /** The summed cost of the pairs made. */
  readonly total: number;
}

/** The most cells (slots × targets) one solve takes. Past it the caller splits the problem. */
export const MAX_ASSIGNMENT_CELLS = 250_000;

interface Prepared {
  readonly cost: readonly (readonly number[])[];
  readonly sources: number;
  readonly targets: number;
  /** Each slot's source, in source order. */
  readonly slotSource: readonly number[];
}

function prepare(cost: readonly (readonly number[])[], options: AssignmentOptions | undefined, helper: string): Prepared {
  if (!isReadonlyArray(cost)) throw new RangeError(`${helper}: cost must be a list of rows, one per source.`);
  const sources = cost.length;
  const targets = sources === 0 ? 0 : (cost[0]?.length ?? 0);
  cost.forEach((row, s) => {
    if (!isReadonlyArray(row) || row.length !== targets) {
      throw new RangeError(`${helper}: every cost row needs one entry per target (${targets}); row ${s} has ${isReadonlyArray(row) ? row.length : "none"}.`);
    }
    row.forEach((c, t) => {
      if (typeof c !== "number" || Number.isNaN(c) || c < 0 || c === -Infinity) {
        throw new RangeError(`${helper}: cost[${s}][${t}] is ${String(c)}. Give a number of 0 or more, or Infinity for a pair that is not allowed.`);
      }
    });
  });
  const capacity = options?.capacity;
  if (capacity !== undefined && (!isReadonlyArray(capacity) || capacity.length !== sources)) {
    throw new RangeError(`${helper}: capacity needs one entry per source (${sources}).`);
  }
  const slotSource: number[] = [];
  for (let s = 0; s < sources; s++) {
    const k = capacity ? capacity[s] : 1;
    if (typeof k !== "number" || !Number.isInteger(k) || k < 0) {
      throw new RangeError(`${helper}: capacity[${s}] is ${String(k)}. Give a whole number of 0 or more.`);
    }
    // More slots than targets can never be used.
    const slots = slotSource.length + Math.min(k, targets);
    if (slots * targets > MAX_ASSIGNMENT_CELLS) {
      throw new RangeError(`${helper}: ${slots} source slots by ${targets} targets is more than ${MAX_ASSIGNMENT_CELLS} pairs. Split the job, for example by level or zone.`);
    }
    while (slotSource.length < slots) slotSource.push(s);
  }
  return { cost, sources, targets, slotSource };
}

/**
 * Least-cost assignment of `rows` to distinct columns, rows ≤ columns,
 * every entry finite. Returns the column of each row.
 */
function hungarian(rows: number, cols: number, at: (r: number, c: number) => number): number[] {
  // 1-based arrays, as in the textbook form: index 0 is the virtual column.
  const u = new Float64Array(rows + 1);
  const v = new Float64Array(cols + 1);
  const rowOfCol = new Int32Array(cols + 1);
  const way = new Int32Array(cols + 1);
  const minv = new Float64Array(cols + 1);
  const used = new Uint8Array(cols + 1);
  for (let r = 1; r <= rows; r++) {
    rowOfCol[0] = r;
    let col0 = 0;
    minv.fill(Infinity);
    used.fill(0);
    do {
      used[col0] = 1;
      const r0 = rowOfCol[col0] ?? 0;
      let delta = Infinity;
      let col1 = 0;
      for (let c = 1; c <= cols; c++) {
        if (used[c]) continue;
        const reduced = at(r0 - 1, c - 1) - (u[r0] ?? 0) - (v[c] ?? 0);
        if (reduced < (minv[c] ?? Infinity)) {
          minv[c] = reduced;
          way[c] = col0;
        }
        if ((minv[c] ?? Infinity) < delta) {
          delta = minv[c] ?? Infinity;
          col1 = c;
        }
      }
      // Column zero is a sentinel, never a valid next step.
      if (!col1 || !Number.isFinite(delta)) throw new RangeError("solveAssignment: rescale the costs to preserve finite comparisons.");
      for (let c = 0; c <= cols; c++) {
        if (used[c]) {
          const rr = rowOfCol[c] ?? 0;
          u[rr] = (u[rr] ?? 0) + delta;
          v[c] = (v[c] ?? 0) - delta;
        } else {
          minv[c] = (minv[c] ?? 0) - delta;
        }
      }
      col0 = col1;
    } while ((rowOfCol[col0] ?? 0) !== 0);
    do {
      const col1 = way[col0] ?? 0;
      rowOfCol[col0] = rowOfCol[col1] ?? 0;
      col0 = col1;
    } while (col0 !== 0);
  }
  const colOfRow = new Array<number>(rows).fill(-1);
  for (let c = 1; c <= cols; c++) {
    const r = rowOfCol[c] ?? 0;
    if (r > 0) colOfRow[r - 1] = c - 1;
  }
  return colOfRow;
}

function summed(cost: readonly (readonly number[])[], sourceOf: readonly (number | null)[]): AssignmentSolution {
  let total = 0;
  let assigned = 0;
  sourceOf.forEach((s, t) => {
    if (s === null) return;
    total += cost[s]?.[t] ?? 0;
    assigned++;
  });
  if (!Number.isFinite(total)) throw new RangeError("Rescale the costs to preserve a finite assignment total.");
  return { sourceOf, assigned, total };
}

/**
 * Serve as many targets as possible, then at least total cost. `cost[s][t]`
 * is source `s` serving target `t`; `Infinity` forbids the pair.
 */
export function solveAssignment(cost: readonly (readonly number[])[], options?: AssignmentOptions): AssignmentSolution {
  const { targets, slotSource } = prepare(cost, options, "solveAssignment");
  const sourceOf = new Array<number | null>(targets).fill(null);
  const slots = slotSource.length;
  if (slots === 0 || targets === 0) return summed(cost, sourceOf);

  let largest = 0;
  for (const row of cost) for (const c of row) if (c !== Infinity && c > largest) largest = c;
  // More than any whole assignment of allowed pairs can cost, so fewer forbidden pairs always wins.
  const forbidden = 2 * (largest * Math.min(slots, targets) + 1);
  if (!Number.isFinite(forbidden)) throw new RangeError("solveAssignment: rescale the costs to preserve a finite penalty.");
  const slotCost = (slot: number, t: number): number => {
    const c = cost[slotSource[slot] ?? 0]?.[t] ?? Infinity;
    return c === Infinity ? forbidden : c;
  };

  if (slots <= targets) {
    const targetOfSlot = hungarian(slots, targets, slotCost);
    targetOfSlot.forEach((t, slot) => {
      const s = slotSource[slot] ?? 0;
      if (t >= 0 && cost[s]?.[t] !== Infinity) sourceOf[t] = s;
    });
  } else {
    const slotOfTarget = hungarian(targets, slots, (t, slot) => slotCost(slot, t));
    slotOfTarget.forEach((slot, t) => {
      const s = slotSource[slot] ?? 0;
      if (slot >= 0 && cost[s]?.[t] !== Infinity) sourceOf[t] = s;
    });
  }
  return summed(cost, sourceOf);
}

/**
 * The nearest-first answer, for comparison: targets in the order given,
 * each taking the cheapest allowed source with room left (the first such
 * source on a tie).
 */
export function nearestFirstAssignment(cost: readonly (readonly number[])[], options?: AssignmentOptions): AssignmentSolution {
  const { sources, targets, slotSource } = prepare(cost, options, "nearestFirstAssignment");
  const room = new Array<number>(sources).fill(0);
  for (const s of slotSource) room[s] = (room[s] ?? 0) + 1;
  const sourceOf = new Array<number | null>(targets).fill(null);
  for (let t = 0; t < targets; t++) {
    let best: number | null = null;
    for (let s = 0; s < sources; s++) {
      const c = cost[s]?.[t] ?? Infinity;
      if ((room[s] ?? 0) <= 0 || c === Infinity) continue;
      if (best === null || c < (cost[best]?.[t] ?? Infinity)) best = s;
    }
    if (best !== null) {
      sourceOf[t] = best;
      room[best] = (room[best] ?? 0) - 1;
    }
  }
  return summed(cost, sourceOf);
}
