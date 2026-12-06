// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/** Physical points are in millimetres. Title-block bounds are normalized from the visible page's top left. */
export interface PlotPaperMm { readonly widthMm: number; readonly heightMm: number }
export interface PlotPointMm { readonly xMm: number; readonly yMm: number }
export interface PlotBox { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }

const mm = z.number().positive().max(1e9);
const text = z.string().trim().min(1).max(160);
const paper = z.object({ widthMm: mm.max(10000), heightMm: mm.max(10000) }).strict();
const fraction = z.number().min(0).max(1);
const region = z.object({ left: fraction, top: fraction, right: fraction, bottom: fraction }).strict().refine(
  (b) => b.left < b.right && b.top < b.bottom, "Select a nonempty title-block region.",
);
const control = { modelDistanceMm: mm, firstLabel: text, secondLabel: text, toleranceMm: mm.max(5) };
const controlText = (value: string): string => value.normalize("NFKC").replace(/\s+/gu, " ").trim();
const usableSpan = (a: z.infer<z.ZodObject<typeof control>>, denominator: number) => a.modelDistanceMm / denominator >= 5 && controlText(a.firstLabel) !== controlText(a.secondLabel);

export const externalPlotExpectationSchema = z.object({
  page: z.number().int().min(1).max(256),
  paper,
  paperToleranceMm: mm.max(10),
  sheetNumber: text,
  titleBlock: z.object({ region, numberText: text, titleText: text, revisionText: text }).strict(),
  /** Explicit drawing-space distance and exact two text anchors on the plotted control marks. */
  scale: z.object({ denominator: mm.max(100000), ...control }).strict(),
  /** Optional second interval at the same intended scale, roughly perpendicular to the first. */
  crossScale: z.object(control).strict().optional(),
}).strict().refine(({ scale, crossScale }) => usableSpan(scale, scale.denominator) && (!crossScale || usableSpan(crossScale, scale.denominator)),
  "Choose distinct scale controls with an expected plotted span of at least 5 mm.");

export type ExternalPlotExpectation = z.infer<typeof externalPlotExpectationSchema>;
export const MAX_EXTERNAL_PLOT_BATCH_PAGES = 64;
export const externalPlotBatchExpectationSchema = z.object({
  schema: z.literal("external-plot-batch/v1"),
  sourceSha256: z.string().regex(/^sha256:[a-f0-9]{64}$/, "Retain the complete original PDF SHA-256."),
  pages: z.array(externalPlotExpectationSchema).min(1).max(MAX_EXTERNAL_PLOT_BATCH_PAGES),
}).strict().refine(({ pages }) => new Set(pages.map((p) => p.page)).size === pages.length &&
  new Set(pages.map((p) => controlText(p.sheetNumber).toLowerCase())).size === pages.length,
"Give each plotted page and expected sheet number once.");

export type ExternalPlotBatchExpectation = z.infer<typeof externalPlotBatchExpectationSchema>;

export interface ExternalPlotEvidence {
  readonly page: number;
  readonly visiblePaper: PlotPaperMm;
  readonly mediaPaper: PlotPaperMm;
  /** These are presence checks over the selected region, not title text copied from the rest of the PDF. */
  readonly titleBlock: { readonly number: boolean; readonly title: boolean; readonly revision: boolean };
  /** Null means an anchor was missing or ambiguous. Do not equate it with an observed zero length. */
  readonly scaleAnchors: readonly [PlotPointMm, PlotPointMm] | null;
  readonly crossScaleAnchors?: readonly [PlotPointMm, PlotPointMm] | null;
}

type PlotIssue = "wrong_page" | "paper_size" | "visible_size" | "title_block" | "scale_unobserved" | "wrong_scale" |
  "cross_scale_unobserved" | "wrong_cross_scale" | "scale_controls_not_perpendicular";

function validPaper(p: PlotPaperMm): boolean {
  return [p.widthMm, p.heightMm].every((n) => Number.isFinite(n) && n > 0);
}

function samePaper(expected: PlotPaperMm, observed: PlotPaperMm, toler: number): boolean {
  return validPaper(observed) && Math.abs(expected.widthMm - observed.widthMm) <= toler &&
    Math.abs(expected.heightMm - observed.heightMm) <= toler;
}

function measuredDistance(points: ExternalPlotEvidence["scaleAnchors"], sheet: PlotPaperMm): number | null {
  if (!points || !validPaper(sheet) || points.length !== 2 || !points.every(({ xMm, yMm }) => Number.isFinite(xMm) &&
    Number.isFinite(yMm) && xMm >= 0 && xMm <= sheet.widthMm && yMm >= 0 && yMm <= sheet.heightMm)) return null;
  const [a, b] = points;
  return Math.hypot(a.xMm - b.xMm, a.yMm - b.yMm);
}

function angleBetween(a: NonNullable<ExternalPlotEvidence["scaleAnchors"]>, b: NonNullable<ExternalPlotEvidence["scaleAnchors"]>): number {
  const ax = a[1].xMm - a[0].xMm, ay = a[1].yMm - a[0].yMm, bx = b[1].xMm - b[0].xMm, by = b[1].yMm - b[0].yMm;
  return Math.acos(Math.min(1, Math.abs(ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by)))) * 180 / Math.PI;
}

/** Compare supplied measurements. Only the local parser can attest they were actually observed on particular bytes. */
export function assessExternalPlot(expected: ExternalPlotExpectation, observed: ExternalPlotEvidence) {
  const reviewed = externalPlotExpectationSchema.parse(expected);
  const issues: PlotIssue[] = [];
  if (observed.page !== reviewed.page) issues.push("wrong_page");
  if (!samePaper(reviewed.paper, observed.mediaPaper, reviewed.paperToleranceMm)) issues.push("paper_size");
  if (!samePaper(reviewed.paper, observed.visiblePaper, reviewed.paperToleranceMm)) issues.push("visible_size");
  if (observed.titleBlock.number !== true || observed.titleBlock.title !== true || observed.titleBlock.revision !== true) issues.push("title_block");
  const expectedSpanMm = reviewed.scale.modelDistanceMm / reviewed.scale.denominator;
  const measuredSpanMm = measuredDistance(observed.scaleAnchors, observed.visiblePaper);
  if (measuredSpanMm === null) issues.push("scale_unobserved");
  else if (measuredSpanMm <= 0 || Math.abs(measuredSpanMm - expectedSpanMm) > reviewed.scale.toleranceMm) issues.push("wrong_scale");
  let crossScale;
  if (reviewed.crossScale) {
    const points = observed.crossScaleAnchors ?? null;
    const expectedMm = reviewed.crossScale.modelDistanceMm / reviewed.scale.denominator;
    const measuredMm = measuredDistance(points, observed.visiblePaper);
    const angleDeg = measuredSpanMm && measuredMm && observed.scaleAnchors && points ? angleBetween(observed.scaleAnchors, points) : null;
    if (measuredMm === null) issues.push("cross_scale_unobserved");
    else if (measuredMm <= 0 || Math.abs(measuredMm - expectedMm) > reviewed.crossScale.toleranceMm) issues.push("wrong_cross_scale");
    if (angleDeg !== null && angleDeg < 85) issues.push("scale_controls_not_perpendicular");
    crossScale = { expectedSpanMm: expectedMm, measuredSpanMm: measuredMm, angleDeg };
  }
  return { status: issues.length ? "needs_review" as const : "matches_selected_controls" as const, issues, expectedSpanMm, measuredSpanMm, ...(crossScale ? { crossScale } : {}) };
}
