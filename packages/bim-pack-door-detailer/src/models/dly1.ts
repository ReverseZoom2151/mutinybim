/**
 * DLY-1 as a `Spec`: a literal port of formal/parts/DLY1Opening.tla. A delayed-egress lock on a single swinging leaf:
 * holding the exit device through its qualifying interval starts an irreversible delay, and the lock releases when it runs out. Loss of power or a
 * fire alarm releases it too, and it stays released until a manual reset at the door. A synthetic generic opening:
 * hardware classes only.
 *
 * The approved delay (ApprovedTicks) is the project's requirement, as the authority approved it; the controller's
 * setting (DelayTicks) is a separate constant. Neither is a code value here: both come from the detailing, as the user
 * enters them, and the model never assumes one equals the other.
 *
 * Each definition below names the TLA+ definition it ports. A mandatory test holds the port's complete reachable graph
 * byte-identical to the graph TLC dumped for each configuration in formal/openings/DLY-1/. That covers those constants
 * only; for other delays the port is a literal transcription that TLC hasn't checked.
 */
import type { Action, Spec } from "../explore";
import { pickChecks, type ModelOptions } from "./common";

/** The module's CONSTANTS. Timers count ticks of 0.5 s. */
export interface Dly1Constants {
  /** The controller's egress delay setting. */
  readonly DelayTicks: number;
  /** The delay the authority approved for the project: a requirement, not the controller's setting. */
  readonly ApprovedTicks: number;
  /** Time before commitment and its independent project limit. Zero means immediate. */
  readonly NuisanceTicks: number;
  readonly ApprovedNuisanceTicks: number;
  /** Fault: the initiating contact also resets, so letting go of the device cancels a running delay. */
  readonly ResetOnRelease: boolean;
}

/** The module's VARIABLES. */
export interface Dly1State {
  readonly [k: string]: boolean | number | string;
  readonly power: boolean;
  readonly fire: boolean;
  readonly pushing: boolean;
  readonly committed: boolean;
  readonly delayLeft: number;
  readonly released: boolean;
  readonly alarm: boolean;
  readonly doorOpen: boolean;
}

export const DLY1_VARIABLES = ["power", "fire", "pushing", "committed", "delayLeft", "released", "alarm", "doorOpen"] as const;

/** design.cfg's constants: a 15 s controller delay against an approved 15 s. */
export const DLY1_DESIGN: Dly1Constants = { DelayTicks: 30, ApprovedTicks: 30, NuisanceTicks: 0, ApprovedNuisanceTicks: 4, ResetOnRelease: false };

/** design.cfg's checks, in its order (a test holds this list to the file). */
export const DLY1_DESIGN_INVARIANTS = ["TypeOK", "NuisanceBound", "ReleaseByDeadline", "AlarmWhileCommitted", "FireRelease"] as const;
export const DLY1_DESIGN_PROPERTIES = ["IrrevocableOnceCommitted"] as const;

export const DLY1_SWITCHES = ["ResetOnRelease"] as const;
export const DLY1_TIMERS = ["DelayTicks", "ApprovedTicks", "NuisanceTicks", "ApprovedNuisanceTicks"] as const;

/** ASSUME: whole ticks, zero allowed for nuisance time, ResetOnRelease Boolean (TLC refuses anything else). */
export function checkDly1Constants(c: Dly1Constants): void {
  const r = c as unknown as Readonly<Record<string, unknown>>;
  for (const k of DLY1_TIMERS) {
    const v = r[k];
    const min = k === "NuisanceTicks" || k === "ApprovedNuisanceTicks" ? 0 : 1;
    if (typeof v !== "number" || !Number.isInteger(v) || v < min) throw new Error(`DLY-1 ASSUME fails: ${k} must be a whole number of ticks at least ${min}`);
  }
  for (const k of DLY1_SWITCHES) if (typeof r[k] !== "boolean") throw new Error(`DLY-1 ASSUME fails: ${k} must be Boolean`);
}

export function dly1Spec(c: Dly1Constants, options: ModelOptions = {}): Spec<Dly1State> {
  checkDly1Constants(c);
  const set = (s: Dly1State, changes: Partial<Dly1State>): Dly1State => ({ ...s, ...changes }) as Dly1State;
  const when = (guard: boolean, next: () => Dly1State): readonly Dly1State[] => (guard ? [next()] : []);

  const unlocked = (s: Dly1State) => !(s.power && !s.released); // Unlocked

  const push: Action<Dly1State> = {
    name: "Push",
    next: (s) =>
      when(!s.pushing && !s.doorOpen, () =>
        set(s, { pushing: true, ...(s.power && !s.committed && !s.released ? { committed: c.NuisanceTicks === 0, delayLeft: c.NuisanceTicks || c.DelayTicks, alarm: c.NuisanceTicks === 0 } : {}) }),
      ),
  };
  const letGo: Action<Dly1State> = {
    name: "LetGo",
    next: (s) =>
      when(s.pushing, () =>
        set(s, { pushing: false, ...(!s.committed || (c.ResetOnRelease && !s.released) ? { committed: false, delayLeft: 0, alarm: false } : {}) }),
      ),
  };
  const tick: Action<Dly1State> = {
    name: "Tick",
    next: (s) => when(s.power && !s.released && s.delayLeft > 0, () =>
      !s.committed && s.delayLeft === 1
        ? set(s, { committed: true, delayLeft: c.DelayTicks, alarm: true })
        : set(s, { delayLeft: s.delayLeft - 1, released: s.delayLeft === 1 }),
    ),
  };
  const open: Action<Dly1State> = { name: "Open", next: (s) => when(!s.doorOpen && unlocked(s), () => set(s, { doorOpen: true, pushing: false })) };
  const close: Action<Dly1State> = { name: "Close", next: (s) => when(s.doorOpen, () => set(s, { doorOpen: false })) };
  const reset: Action<Dly1State> = {
    name: "Reset",
    next: (s) => when(s.released && s.power && !s.fire && !s.doorOpen && !s.pushing, () => set(s, { released: false, committed: false, alarm: false, delayLeft: 0 })),
  };
  const powerLoss: Action<Dly1State> = { name: "PowerLoss", next: (s) => when(s.power, () => set(s, { power: false, released: true, delayLeft: 0 })) };
  const powerReturn: Action<Dly1State> = { name: "PowerReturn", next: (s) => when(!s.power, () => set(s, { power: true })) };
  const fireOn: Action<Dly1State> = { name: "FireOn", next: (s) => when(!s.fire, () => set(s, { fire: true, released: true, delayLeft: 0 })) };
  const fireOff: Action<Dly1State> = { name: "FireOff", next: (s) => when(s.fire, () => set(s, { fire: false })) };

  const isInt = (v: number, hi: number) => Number.isInteger(v) && v >= 0 && v <= hi;
  const invariants: Record<string, (s: Dly1State) => boolean> = {
    TypeOK: (s) =>
      ["power", "fire", "pushing", "committed", "released", "alarm", "doorOpen"].every((k) => typeof s[k] === "boolean") && isInt(s.delayLeft, s.committed ? c.DelayTicks : c.NuisanceTicks),
    NuisanceBound: (s) => s.committed || s.delayLeft === 0 || c.NuisanceTicks - s.delayLeft < c.ApprovedNuisanceTicks,
    // (committed /\ ~Unlocked) => DelayTicks - delayLeft < ApprovedTicks
    ReleaseByDeadline: (s) => !(s.committed && !unlocked(s)) || c.DelayTicks - s.delayLeft < c.ApprovedTicks,
    AlarmWhileCommitted: (s) => !s.committed || s.alarm,
    FireRelease: (s) => !s.fire || unlocked(s),
  };
  const properties: Record<string, (a: Dly1State, b: Dly1State) => boolean> = {
    // [][(committed /\ ~released) => committed']_vars
    IrrevocableOnceCommitted: (a, b) => !(a.committed && !a.released) || b.committed,
  };

  return {
    variables: DLY1_VARIABLES,
    init: [{ power: true, fire: false, pushing: false, committed: false, delayLeft: 0, released: false, alarm: false, doorOpen: false }],
    actions: [push, letGo, tick, open, close, reset, powerLoss, powerReturn, fireOn, fireOff],
    ...pickChecks("DLY-1", invariants, properties, options.invariants ?? DLY1_DESIGN_INVARIANTS, options.properties ?? DLY1_DESIGN_PROPERTIES),
  };
}
