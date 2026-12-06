// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson } from "@permitzip/bim-kernel";

/** Scope is explicitly one reference day in local standard time. No DST or optimizer. */
export interface OperationWindow {
  readonly fromMinute: number;
  readonly toMinute: number;
  readonly mode: "normal" | "setback";
}

export interface OperationsBasis {
  readonly model: { readonly id: string; readonly revision: number; readonly digest: string };
  readonly drawings: readonly { readonly viewId: string; readonly digest: string }[];
  readonly weather: { readonly source: "authored_design_days"; readonly clock: "local_standard_time"; readonly utcOffsetMinutes: number; readonly siteDigest: string; readonly designDaysDigest: string; readonly designDayIds: readonly string[] };
  readonly occupancy: readonly { readonly spaceId: string; readonly declaredPeople: number | null; readonly useId: string | null; readonly useLibraryId: string | null; readonly useRevision: number | null; readonly densityPeoplePerM2: number | null }[];
}

export interface OperationsSnapshot {
  readonly format: "mutiny-synthetic-operations-v1";
  readonly id: string;
  readonly basis: OperationsBasis;
  readonly schedules: readonly { readonly spaceId: string; readonly windows: readonly OperationWindow[] }[];
}

export const sha512 = (bytes: string | Uint8Array): string => `sha512:${createHash("sha512").update(bytes).digest("hex")}`;
export const snapshotDigest = (snapshot: unknown): string => sha512(canonicalJson(snapshot));
const DAY = 24 * 60;

export function validateOperationWindows(windows: readonly OperationWindow[]): void {
  assert.ok(windows.length > 0 && windows.length <= 48, "Expected 1–48 operating windows per space");
  let last = 0;
  for (const { fromMinute, toMinute, mode } of windows) {
    assert.ok(Number.isInteger(fromMinute) && Number.isInteger(toMinute) &&
      fromMinute === last && toMinute > fromMinute && toMinute <= DAY, "Operating windows must cover the reference day without gaps or overlaps");
    assert.ok(mode === "normal" || mode === "setback", "Unknown operation mode");
    last = toMinute;
  }
  assert.equal(last, DAY, "Operating windows do not cover the whole reference day");
}

function verifySnapshot(snapshot: OperationsSnapshot, expected: string, basis: OperationsBasis): Map<string, readonly OperationWindow[]> {
  assert.match(expected, /^sha512:[0-9a-f]{128}$/);
  assert.equal(snapshotDigest(snapshot), expected, "Snapshot bytes do not match the retained content pin");
  assert.equal(snapshot.format, "mutiny-synthetic-operations-v1");
  assert.ok(snapshot.id.length > 0);
  assert.deepEqual(snapshot.basis.model, basis.model, "Pinned model or revision changed");
  assert.deepEqual(snapshot.basis.drawings, basis.drawings, "Pinned drawing bytes or view changed");
  assert.deepEqual(snapshot.basis.weather, basis.weather, "Weather or clock basis changed");
  assert.deepEqual(snapshot.basis.occupancy, basis.occupancy, "Occupancy assumptions changed");

  const ids = new Set(basis.occupancy.map((o) => o.spaceId));
  const result = new Map<string, readonly OperationWindow[]>();
  for (const { spaceId, windows } of snapshot.schedules) {
    assert.ok(ids.has(spaceId) && !result.has(spaceId), "Unknown or duplicate operator schedule scope");
    validateOperationWindows(windows);
    result.set(spaceId, windows);
  }
  assert.equal(result.size, ids.size, "Missing operator schedule in pinned space scope");
  return result;
}

/** Reopen using separately retained pins and independently reconstructed model/drawing basis. */
export function compareOperationsSnapshots(
  baseline: OperationsSnapshot, baselineDigest: string,
  option: OperationsSnapshot, optionDigest: string,
  trustedBasis: OperationsBasis,
) {
  const a = verifySnapshot(baseline, baselineDigest, trustedBasis);
  const b = verifySnapshot(option, optionDigest, trustedBasis);
  assert.notEqual(baseline.id, option.id, "The baseline and scenario need distinct IDs");
  return {
    baseline: { id: baseline.id, digest: baselineDigest },
    scenario: { id: option.id, digest: optionDigest },
    clock: trustedBasis.weather.clock,
    utcOffsetMinutes: trustedBasis.weather.utcOffsetMinutes,
    basisPreserved: true,
    results: trustedBasis.occupancy.map(({ spaceId }) => {
      const first = a.get(spaceId)!;
      const second = b.get(spaceId)!;
      let i = 0, j = 0, t = 0, addedNormalMinutes = 0, removedNormalMinutes = 0;
      const changed: { fromMinute: number; toMinute: number; before: OperationWindow["mode"]; after: OperationWindow["mode"] }[] = [];
      while (t < DAY) {
        const before = first[i]!;
        const after = second[j]!;
        const end = Math.min(before.toMinute, after.toMinute);
        if (before.mode !== after.mode) {
          if (after.mode === "normal") addedNormalMinutes += end - t;
          else removedNormalMinutes += end - t;
          const previous = changed.at(-1);
          if (previous?.toMinute === t && previous.before === before.mode && previous.after === after.mode) previous.toMinute = end;
          else changed.push({ fromMinute: t, toMinute: end, before: before.mode, after: after.mode });
        }
        if (before.toMinute === end) i++;
        if (after.toMinute === end) j++;
        t = end;
      }
      const minutes = (windows: readonly OperationWindow[]) => windows.reduce((n, w) => n + (w.mode === "normal" ? w.toMinute - w.fromMinute : 0), 0);
      return { spaceId, baselineNormalMinutes: minutes(first), scenarioNormalMinutes: minutes(second), addedNormalMinutes, removedNormalMinutes, changed };
    }),
    modeledEnergy: false,
    liveControl: false,
  } as const;
}
