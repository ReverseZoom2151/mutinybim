// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";

export interface ApertureKnot {
  readonly second: number;
  readonly grossApertureM2: number;
}

export interface Phase {
  readonly id: "departure" | "return" | "recovery";
  readonly fromSecond: number;
  readonly toSecond: number;
}

export interface FixtureRow extends Phase {
  readonly value: number;
  readonly unit: "m2*s";
}

const round = (value: number) => Number(value.toFixed(6));

function exposure(knots: readonly ApertureKnot[], phase: Phase): number | null {
  if (phase.fromSecond < knots[0]!.second || phase.toSecond > knots.at(-1)!.second) return null;
  let areaTime = 0;
  for (let i = 0; i + 1 < knots.length; i++) {
    const a = knots[i]!, b = knots[i + 1]!;
    const start = Math.max(a.second, phase.fromSecond), end = Math.min(b.second, phase.toSecond);
    if (end <= start) continue;
    const area = (time: number) => a.grossApertureM2 + (b.grossApertureM2 - a.grossApertureM2) * (time - a.second) / (b.second - a.second);
    areaTime += (area(start) + area(end)) * (end - start) / 2;
  }
  return round(areaTime);
}

/** Read the declared geometric aperture only. It is not a flow or energy calculation. */
export function reviewPhaseAperture(
  phases: readonly Phase[],
  knots: readonly ApertureKnot[] | null,
  imported: readonly FixtureRow[],
  illustrativeFactors: readonly number[],
) {
  let prev = -1;
  for (const phase of phases) {
    assert.ok(Number.isInteger(phase.fromSecond) && Number.isInteger(phase.toSecond) && phase.fromSecond >= 0 &&
      phase.fromSecond >= prev && phase.toSecond > phase.fromSecond && phase.toSecond <= 86_400, "Invalid or overlapping phase interval");
    prev = phase.toSecond;
  }
  assert.equal(new Set(phases.map((p) => p.id)).size, phases.length, "Duplicate phase");
  if (knots) {
    assert.ok(knots.length >= 2, "Need at least two geometry knots");
    prev = -1;
    for (const knot of knots) {
      assert.ok(Number.isInteger(knot.second) && knot.second > prev && knot.second <= 86_400 &&
        Number.isFinite(knot.grossApertureM2) && knot.grossApertureM2 >= 0, "Invalid geometry knot");
      prev = knot.second;
    }
  }
  assert.ok(illustrativeFactors.length > 0 && illustrativeFactors.every((f) => Number.isFinite(f) && f >= 0 && f <= 1), "Invalid illustrative factors");
  const importedByPhase = new Map<Phase["id"], FixtureRow>();
  for (const row of imported) {
    const p = phases.find((phase) => phase.id === row.id);
    assert.ok(p && !importedByPhase.has(row.id), "Unexpected or duplicate imported phase");
    assert.ok(p.fromSecond === row.fromSecond && p.toSecond === row.toSecond, "Imported phase interval does not match");
    assert.ok(row.unit === "m2*s" && Number.isFinite(row.value) && row.value >= 0, "Imported synthetic quantity or unit does not match");
    importedByPhase.set(row.id, row);
  }
  return phases.map((phase) => {
    const value = knots ? exposure(knots, phase) : null;
    const reference = importedByPhase.get(phase.id)?.value ?? null;
    return {
      ...phase,
      calculated: { provenance: "calculated_from_declared_geometry", unit: "m2*s", value, status: value === null ? "missing_geometry_coverage" : "available" },
      imported: { provenance: "imported_synthetic_reference", unit: "m2*s", value: reference, status: reference === null ? "missing_fixture_row" : "available" },
      geometricDeltaToFixtureM2Seconds: value === null || reference === null ? null : round(value - reference),
      sensitivity: illustrativeFactors.map((factor) => ({ provenance: "assumed_geometric_factor", factor, unit: "m2*s", value: value === null ? null : round(value * factor) })),
      energy: { status: "not_run_transient_input_unavailable", unit: "Wh", value: null },
    } as const;
  });
}
