// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { convert } from "@permitzip/bim-units";

const label = z.string().trim().min(1).max(160).regex(/^[^\p{Cc}]+$/u);
const digest = z.string().regex(/^sha512:[a-f0-9]{128}$/u);
const count = z.number().int().min(1).max(10_000_000);
const unit = z.enum(["m", "mm", "ft", "ftUS"]);
const coordinate = z.number().finite().min(-1e9).max(1e9);
const xyz = z.tuple([coordinate, coordinate, coordinate]);
const r = z.number().finite().min(-1).max(1);
const orientation = z.tuple([r, r, r, r, r, r, r, r, r]);
const units = z.strictObject({ horizontal: unit, vertical: unit });
const datum = z.strictObject({ projectedCrs: label, horizontalDatum: label, verticalDatum: label });
const plan = z.strictObject({
  format: z.literal("mutiny-survey-conversion-v1"),
  original: z.discriminatedUnion("format", [
    z.strictObject({ format: z.literal("laz"), digest, declaredPoints: count }),
    z.strictObject({ format: z.literal("e57"), digest, declaredPoints: count, scanIndex: z.number().int().min(0).max(1_000_000) }),
  ]),
  converted: z.strictObject({ digest, unit: units }),
  source: z.strictObject({ unit: units, frame: z.enum(["survey-local-xyz", "declared-projected-enu"]) }),
  datum, conversionRef: label, independentSourceReadRef: label,
  placement: z.strictObject({ rotationRowMajor: orientation, translateMm: xyz }),
  toleranceMm: z.number().finite().positive().max(1_000),
  control: z.array(z.strictObject({ id: label, sourcePoint: count, targetPoint: count, originalXyz: xyz })).min(3).max(64),
});

export type SurveyConversionPlan = z.output<typeof plan>;
type Point3 = readonly [number, number, number];
const dot = (a: Point3, b: Point3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Point3, b: Point3): Point3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const subtract = (a: Point3, b: Point3): Point3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const rowsOf = ([a, b, c, d, e, f, g, h, i]: SurveyConversionPlan["placement"]["rotationRowMajor"]): readonly [Point3, Point3, Point3] =>
  [[a, b, c], [d, e, f], [g, h, i]];
const asMm = ([x, y, z]: Point3, declared: SurveyConversionPlan["source"]["unit"]): Point3 =>
  [convert(x, declared.horizontal, "mm"), convert(y, declared.horizontal, "mm"), convert(z, declared.vertical, "mm")];

export function readSurveyConversionPlan(raw: unknown): SurveyConversionPlan {
  const parsed = plan.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid survey conversion basis at ${parsed.error.issues[0]?.path.join(".") || "basis"}.`);
  const data = parsed.data;
  const [a, b, c] = rowsOf(data.placement.rotationRowMajor);
  if ([dot(a, a) - 1, dot(b, b) - 1, dot(c, c) - 1, dot(a, b), dot(a, c), dot(b, c), dot(a, cross(b, c)) - 1].some((err) => Math.abs(err) > 1e-8)) {
    throw new Error("Provide a proper rigid rotation, not a reflection, scale or shear.");
  }
  if (data.source.frame === "declared-projected-enu" && (data.placement.translateMm.some((n) => n !== 0)
    || data.placement.rotationRowMajor.some((n, i) => n !== (i % 4 === 0 ? 1 : 0)))) {
    throw new Error("Projected source points must keep this same declared datum and orientation. Declare a survey-local frame for a recorded local placement.");
  }
  if (data.control.some(({ sourcePoint, targetPoint }) => sourcePoint > data.original.declaredPoints || targetPoint > data.original.declaredPoints)
    || new Set(data.control.map(({ id }) => id)).size !== data.control.length
    || new Set(data.control.map(({ sourcePoint }) => sourcePoint)).size !== data.control.length
    || new Set(data.control.map(({ targetPoint }) => targetPoint)).size !== data.control.length) {
    throw new Error("Name each control and each source and converted point once, within the declared selection.");
  }
  const points = data.control.map(({ originalXyz }) => asMm(originalXyz, data.source.unit));
  const vectors = points.slice(1).map((p) => subtract(p, points[0]!));
  const first = vectors.find((v) => Math.hypot(...v) > 0);
  if (!first || !vectors.some((v) => Math.hypot(...cross(first, v)) > 1e-8 * Math.hypot(...first) * Math.hypot(...v))) {
    throw new Error("Supply at least three non-collinear source controls to check the declared orientation.");
  }
  return data;
}

/** Recompute declared rigid control residuals. The file readers and access policy are the host's. */
export function compareSurveyConversionControls(data: SurveyConversionPlan, measured: ReadonlyMap<number, Point3>) {
  const [a, b, c] = rowsOf(data.placement.rotationRowMajor), [tx, ty, tz] = data.placement.translateMm;
  return data.control.map(({ id, sourcePoint, targetPoint, originalXyz }) => {
    const before = asMm(originalXyz, data.source.unit);
    const expectedTargetMm: Point3 = [dot(a, before) + tx, dot(b, before) + ty, dot(c, before) + tz];
    const originalTarget = measured.get(targetPoint);
    const observedTargetMm = originalTarget ? asMm(originalTarget, data.converted.unit) : null;
    const residualMm = observedTargetMm ? Math.hypot(...subtract(observedTargetMm, expectedTargetMm)) : null;
    const standing = residualMm === null ? "missing" as const : residualMm <= data.toleranceMm ? "matched" as const : "outside_tolerance" as const;
    return { id, sourcePoint, targetPoint, originalXyz, expectedTargetMm, observedTargetMm, residualMm, standing };
  });
}
