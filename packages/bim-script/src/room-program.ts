import { outlineProblem, spaceAreaM2, type BimElement } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { ScriptRunError } from "./context";
import { jsonBytes, MAX_SCRIPT_REPORT_BYTES } from "./output";

export interface RoomProgramUse {
  readonly libraryId: string;
  readonly useId: string;
}

export interface RoomProgramTarget {
  readonly use: RoomProgramUse;
  readonly requiredCount?: number;
  readonly targetAreaPerSpace?: Measure;
}

export interface RoomProgramSpec {
  readonly name: string;
  readonly targets: readonly RoomProgramTarget[];
  readonly actualSpaceIds: readonly string[];
}

export type RoomProgramSpaceEvidence =
  | { readonly spaceId: string; readonly status: "measured"; readonly use: RoomProgramUse; readonly planArea: Measure; readonly differenceFromTarget: Measure | null }
  | { readonly spaceId: string; readonly status: "outside_program"; readonly use: RoomProgramUse }
  | {
      readonly spaceId: string;
      readonly status: "not_checked";
      readonly use?: RoomProgramUse;
      readonly reason: "unread" | "not_a_space" | "no_use" | "unplaced" | "unreviewed_detection" | "open_boundary" | "unsupported_bounds" | "invalid_outline";
    };

export interface RoomProgramRow {
  readonly use: RoomProgramUse;
  readonly requiredCount: number | null;
  readonly targetAreaPerSpace: Measure | null;
  /** Model spaces with a measured plan area, even when other supplied spaces are unknown. */
  readonly measuredCount: number;
  readonly measuredPlanArea: Measure | null;
  /** Null if an unread/unclassified selection or ambiguous geometry could affect this use. */
  readonly actualCount: number | null;
  readonly countDifference: number | null;
  readonly uncheckedForUse: number;
}

export interface RoomProgramComparison {
  readonly name: string;
  readonly scope: "supplied_spaces_only";
  readonly status: "compared" | "partial";
  readonly suppliedCount: number;
  readonly unclassifiedCount: number;
  readonly outsideProgramCount: number;
  readonly rows: readonly RoomProgramRow[];
  readonly spaces: readonly RoomProgramSpaceEvidence[];
  readonly omittedSpaceDetails: number;
}

const MAX_TARGETS = 16;
const MAX_SPACES = 64;
const MAX_DETAILS = 30;
const DETAIL_BUDGET = MAX_SCRIPT_REPORT_BYTES - 1_024;
const EMPTY: Readonly<Record<string, BimElement>> = {};
const useKey = ({ libraryId, useId }: RoomProgramUse): string => JSON.stringify([libraryId, useId]);
const area = (m2: number): Measure => measure("area", m2, "m2");

function requireText(raw: unknown, what: string, limit: number): string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > limit) {
    throw new ScriptRunError(`${what} needs 1 to ${limit} characters.`);
  }
  return raw.trim();
}

interface ProgramRowDraft {
  readonly use: RoomProgramUse;
  readonly requiredCount: number | null;
  readonly targetArea: Measure | null;
  measured: number;
  observedM2: number;
  unchecked: number;
}

/** Brief targets are this read's input, not a second store of model requirements. */
export function compareRoomProgram(spec: RoomProgramSpec, find: (id: string) => BimElement | undefined): RoomProgramComparison {
  const name = requireText(spec?.name, "The room program name", 120);
  if (!Array.isArray(spec.targets) || spec.targets.length < 1 || spec.targets.length > MAX_TARGETS) {
    throw new ScriptRunError(`Provide 1 to ${MAX_TARGETS} reviewed use targets at a time.`);
  }
  if (!Array.isArray(spec.actualSpaceIds) || spec.actualSpaceIds.length > MAX_SPACES) {
    throw new ScriptRunError(`Provide up to ${MAX_SPACES} space IDs to compare.`);
  }
  const byUse = new Map<string, ProgramRowDraft>();
  for (const target of spec.targets) {
    const use = {
      libraryId: requireText(target?.use?.libraryId, "A target's space-use library ID", 200),
      useId: requireText(target?.use?.useId, "A target's space-use ID", 200),
    };
    const requiredCount = target.requiredCount ?? null;
    if (requiredCount !== null && (!Number.isSafeInteger(requiredCount) || requiredCount < 0)) {
      throw new ScriptRunError(`${use.useId}: the required count needs to be a whole non-negative number.`);
    }
    const targetArea = target.targetAreaPerSpace ?? null;
    if (targetArea !== null && (targetArea.kind !== "area" || !Number.isFinite(targetArea.value) || targetArea.value <= 0)) {
      throw new ScriptRunError(`${use.useId}: the target needs a positive area per space (for example units.of("area", 18, "m2")).`);
    }
    const key = useKey(use);
    if (byUse.has(key)) throw new ScriptRunError(`${use.useId} appears twice for library ${use.libraryId}. Supply one reviewed target for each use.`);
    byUse.set(key, { use, requiredCount, targetArea: targetArea ? area(targetArea.value) : null, measured: 0, observedM2: 0, unchecked: 0 });
  }

  const ids = [...new Set(spec.actualSpaceIds.map((id) => requireText(id, "A selected space ID", 200)))];
  const evidence: RoomProgramSpaceEvidence[] = [];
  let unclassifiedCount = 0, outsideProgramCount = 0;
  for (const spaceId of ids) {
    const actual = find(spaceId);
    if (actual?.kind !== "space" || !actual.use?.libraryId || !actual.use.useId) {
      unclassifiedCount++;
      evidence.push({ spaceId, status: "not_checked", reason: !actual ? "unread" : actual.kind !== "space" ? "not_a_space" : "no_use" });
      continue;
    }
    const use = { libraryId: actual.use.libraryId, useId: actual.use.useId };
    const row = byUse.get(useKey(use));
    if (!row) {
      outsideProgramCount++;
      evidence.push({ spaceId, status: "outside_program", use });
      continue;
    }
    if (actual.origin.kind === "detected" && !actual.origin.accepted) {
      row.unchecked++;
      evidence.push({ spaceId, status: "not_checked", use, reason: "unreviewed_detection" });
      continue;
    }
    const b = actual.bounds;
    if (!actual.levelId || b.kind === "none" || (b.kind === "bounded" && actual.levelId !== b.levelId)) {
      row.unchecked++;
      evidence.push({ spaceId, status: "not_checked", use, reason: "unplaced" });
      continue;
    }
    if (b.kind === "rooms" || (b.kind === "bounded" && b.open)) {
      row.unchecked++;
      evidence.push({ spaceId, status: "not_checked", use, reason: b.kind === "rooms" ? "unsupported_bounds" : "open_boundary" });
      continue;
    }
    // The existing schedule area helper uses this own outline. Do not let it
    // count a previous outline for an open space or a sum of room references.
    const m2 = outlineProblem(b.outline) === null ? spaceAreaM2(EMPTY, actual) : null;
    if (m2 === null || !Number.isFinite(m2) || m2 <= 0) {
      row.unchecked++;
      evidence.push({ spaceId, status: "not_checked", use, reason: "invalid_outline" });
      continue;
    }
    row.measured++;
    row.observedM2 += m2;
    evidence.push({
      spaceId, status: "measured", use,
      planArea: area(m2),
      differenceFromTarget: row.targetArea ? area(m2 - row.targetArea.value) : null,
    });
  }
  const rows = [...byUse.values()].map((row): RoomProgramRow => {
    const actualCount = ids.length > 0 && unclassifiedCount === 0 && row.unchecked === 0 ? row.measured : null;
    return {
      use: row.use, requiredCount: row.requiredCount, targetAreaPerSpace: row.targetArea,
      measuredCount: row.measured, measuredPlanArea: row.measured > 0 && Number.isFinite(row.observedM2) ? area(row.observedM2) : null,
      actualCount, countDifference: actualCount !== null && row.requiredCount !== null ? actualCount - row.requiredCount : null,
      uncheckedForUse: row.unchecked,
    };
  });
  const status = rows.some((r) => r.actualCount === null || r.requiredCount === null || r.targetAreaPerSpace === null) ? "partial" : "compared";
  const summary = { name, scope: "supplied_spaces_only", status, suppliedCount: ids.length, unclassifiedCount, outsideProgramCount, rows } as const;
  const spaces: RoomProgramSpaceEvidence[] = [];
  let bytes = jsonBytes({ ...summary, spaces, omittedSpaceDetails: evidence.length });
  if (bytes > DETAIL_BUDGET) throw new ScriptRunError("This room program is too large for one script report. Compare fewer target uses at a time.");
  for (const entry of [...evidence.filter((e) => e.status === "not_checked"), ...evidence.filter((e) => e.status !== "not_checked")]) {
    if (spaces.length >= MAX_DETAILS) break;
    const rowBytes = jsonBytes(entry) + (spaces.length ? 1 : 0);
    if (bytes + rowBytes > DETAIL_BUDGET) continue;
    spaces.push(entry);
    bytes += rowBytes;
  }
  return { ...summary, spaces, omittedSpaceDetails: evidence.length - spaces.length };
}
