import type { BimElement } from "../types";
import type { ConstructionStageElement } from "../qto/types";
import { constructionStageIdOf } from "../qto/group";
import { constructionStages, stageMembersOf } from "./members";

/**
 * What the schedule plans for a date: each construction stage is not yet
 * started, under way or due to be finished by then. It reads planned dates
 * only. It never claims what was built on site (record `percentComplete`
 * on the stage for that).
 */

type Elements = Readonly<Record<string, BimElement>>;

export type PlannedStageState = "not-started" | "in-progress" | "complete";

export interface PlannedStageProgress {
  readonly id: string;
  readonly name: string;
  readonly plannedStart: string;
  readonly plannedFinish: string;
  readonly state: PlannedStageState;
  readonly elementIds: readonly string[];
}

export interface PlannedProgressAt {
  readonly date: string;
  /** Stages with planned dates, in sequence order. */
  readonly stages: readonly PlannedStageProgress[];
  /** Stages missing a planned start or finish; their elements always show. */
  readonly undatedStageIds: readonly string[];
  /** Ids per state, over every element in a dated stage. */
  readonly elementIds: Readonly<Record<PlannedStageState, readonly string[]>>;
}

/** True for a real calendar day written YYYY-MM-DD. */
export function isPlannedDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function datesOf(stage: ConstructionStageElement): { readonly start: string; readonly finish: string } | null {
  const start = stage.stage.plannedStart?.slice(0, 10);
  // A milestone sits on its start date.
  const finish = stage.stage.kind === "milestone" ? start : stage.stage.plannedFinish?.slice(0, 10);
  if (!start || !finish || !isPlannedDate(start) || !isPlannedDate(finish) || start > finish) return null;
  return { start, finish };
}

function stateAt(start: string, finish: string, date: string): PlannedStageState {
  if (date < start) return "not-started";
  return date < finish ? "in-progress" : "complete";
}

function checkDate(date: string): void {
  if (!isPlannedDate(date)) throw new Error(`"${date}" is not a date. Write it as YYYY-MM-DD, for example 2027-03-15.`);
}

/** Every planned start and finish date in the schedule, sorted, once each: the steps of a 4D playback. */
export function plannedStageDates(elements: Elements): readonly string[] {
  const out = new Set<string>();
  for (const stage of constructionStages(elements)) {
    const dates = datesOf(stage);
    if (!dates) continue;
    out.add(dates.start);
    out.add(dates.finish);
  }
  return [...out].sort();
}

/** The planned state of each dated construction stage on `date` (YYYY-MM-DD), with its elements. */
export function plannedProgressAt(elements: Elements, date: string): PlannedProgressAt {
  checkDate(date);
  const members = stageMembersOf(elements);
  const stages: PlannedStageProgress[] = [];
  const undatedStageIds: string[] = [];
  const byState: Record<PlannedStageState, string[]> = { "not-started": [], "in-progress": [], complete: [] };
  for (const stage of constructionStages(elements)) {
    const dates = datesOf(stage);
    if (!dates) {
      undatedStageIds.push(stage.id);
      continue;
    }
    const state = stateAt(dates.start, dates.finish, date);
    const elementIds = [...(members.byStage.get(stage.id) ?? [])].filter((id) => elements[id] !== undefined).sort();
    byState[state].push(...elementIds);
    stages.push({ id: stage.id, name: stage.stage.name, plannedStart: dates.start, plannedFinish: dates.finish, state, elementIds });
  }
  return { date, stages, undatedStageIds, elementIds: byState };
}

/**
 * Per element, its stage's planned state on `date`; null when it is in no
 * dated stage. For a live view that hides work not yet started and tones
 * work under way.
 */
export function plannedStateResolver(elements: Elements, date: string): (el: BimElement) => PlannedStageState | null {
  checkDate(date);
  const states = new Map<string, PlannedStageState>();
  for (const stage of constructionStages(elements)) {
    const dates = datesOf(stage);
    if (dates) states.set(stage.id, stateAt(dates.start, dates.finish, date));
  }
  return (el) => {
    if (states.size === 0) return null;
    const stageId = constructionStageIdOf(el);
    return stageId === null ? null : (states.get(stageId) ?? null);
  };
}
