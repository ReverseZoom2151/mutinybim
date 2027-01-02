// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { DRIFT_TOLERANCE_MM, driftPairOf, fitDrift, outlineOf } from "@permitzip/bim-ifc/round-trip-positions";
import { ScriptRunError } from "./context";

/** Positions in the coordinates of each file, converted to millimetres. */
export interface IfcPositionPoint { readonly x: number; readonly y: number; readonly z: number }
export interface IfcPositionSample {
  readonly originMm?: IfcPositionPoint;
  /** Points spanning the body in world coordinates, before taking a bounding box. */
  readonly bodyPointsMm?: readonly IfcPositionPoint[];
}
export interface IfcPositionDriftOptions {
  readonly pairs: readonly { readonly id: string; readonly original: IfcPositionSample; readonly exported: IfcPositionSample }[];
  readonly toleranceMm?: number;
}
export interface IfcPositionDriftRead {
  readonly toleranceMm: number;
  readonly wholeModel: { readonly dxMm: number; readonly dyMm: number; readonly dzMm: number; readonly rotationDeg: number } | null;
  readonly fittedTo: number;
  readonly measured: number;
  readonly notMeasured: number;
  readonly over: number;
  readonly maxMm: number | null;
  readonly objects: readonly {
    readonly id: string; readonly basis: "body" | "placement" | null;
    readonly driftMm: number | null; readonly over: boolean | null;
    readonly reason: "missing_pair" | "indeterminate_fit" | null;
  }[];
}

const point = z.strictObject({ x: z.number(), y: z.number(), z: z.number() });
const sample = z.strictObject({ originMm: point.optional(), bodyPointsMm: z.array(point).nonempty().optional() });
const inputs = z.strictObject({
  pairs: z.array(z.strictObject({ id: z.string().trim().min(1), original: sample, exported: sample })).nonempty(),
  toleranceMm: z.number().nonnegative().optional(),
});
function reading(s: z.infer<typeof sample>) {
  return { origin: s.originMm ?? null, body: s.bodyPointsMm ? outlineOf(s.bodyPointsMm) : null };
}

/** Pure read of explicitly matched samples. No file paths, model reads or writes. */
export function positionDrift(spec: IfcPositionDriftOptions): IfcPositionDriftRead {
  const parsed = inputs.safeParse(spec);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ScriptRunError(`ifc.positionDrift needs matching objects with finite coordinates in mm. Check ${issue?.path.join(".") || "options"} (${issue?.message}).`);
  }
  const { pairs, toleranceMm = DRIFT_TOLERANCE_MM } = parsed.data;
  const seen = new Set<string>();
  const comparable = pairs.map(({ id, original, exported }) => {
    if (seen.has(id)) throw new ScriptRunError(`ifc.positionDrift got "${id}" twice. Match each object once.`);
    seen.add(id);
    return driftPairOf(reading(original), reading(exported));
  });
  const fit = fitDrift(comparable.filter(p => p !== null), toleranceMm);
  if (fit && ![fit.move.dxMm, fit.move.dyMm, fit.move.dzMm, fit.move.rotationDeg].every(Number.isFinite)) {
    throw new ScriptRunError("ifc.positionDrift could not resolve the transformation. Check the coordinate range.");
  }
  let measured = 0, over = 0, maximum = 0;
  const objects = pairs.map(({ id }, index): IfcPositionDriftRead["objects"][number] => {
    const pair = comparable[index];
    if (!pair || !fit) return { id, basis: pair?.basis ?? null, driftMm: null, over: null, reason: pair ? "indeterminate_fit" : "missing_pair" };
    const driftMm = fit.driftMm[measured++];
    if (driftMm === undefined || !Number.isFinite(driftMm)) throw new ScriptRunError(`ifc.positionDrift could not measure "${id}". Check the coordinate range.`);
    maximum = Math.max(maximum, driftMm);
    if (driftMm > toleranceMm) over++;
    return { id, basis: pair.basis, driftMm, over: driftMm > toleranceMm, reason: null };
  });
  return { toleranceMm, wholeModel: fit?.move ?? null, fittedTo: fit?.fittedTo ?? 0, measured, notMeasured: pairs.length - measured, over, maxMm: measured ? maximum : null, objects };
}
