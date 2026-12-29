// SPDX-License-Identifier: Apache-2.0
import { money } from "@permitzip/bim-units";
import type { PricedDelta } from "../qto/delta-price";
import { costReportDigest, type CostReport, type CostReportLine, type CostReportScope, type PinnedCostReport, type PricedTakeoffLineMapping } from "./reconciliation";

export interface PricedDeltaReportInput {
  readonly id: string;
  readonly revision: string;
  /** Which side of a reconciliation this pricing is: the approved budget for the change, or a detailed estimate of it. */
  readonly kind: CostReport["kind"];
  readonly scope: CostReportScope;
  /** Optional map from a priced line's `label` to `{ category, line }`, so the lines key the same as the report they are compared with. */
  readonly lineMap?: Readonly<Record<string, PricedTakeoffLineMapping>>;
}

/** A change order line that has no row in the report, by why. Named, never priced at zero. */
export interface PricedDeltaLineLeftOut {
  readonly reason: "no_rate" | "unchanged" | "existing";
  readonly work?: "demolition";
  readonly group: string;
  readonly label: string;
}

export interface PricedDeltaReport extends PinnedCostReport {
  /** The change order lines the priced delta has no amount for: no rate in the book, rated only by a measure that didn't change, or existing work. */
  readonly notPriced: readonly PricedDeltaLineLeftOut[];
}

const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

/**
 * Turn the change order lines `priceQuantityDeltas` priced into a digest-pinned cost report, so
 * `checkCostReport` and `reconcileCheckedCostReports` read them like any supplied report. Each row
 * keeps its quantity in the rate's unit, the unit and the unit rate, so the arithmetic check sees
 * quantity × rate. A row that takes something off (a negative change) is marked as a deduction: a
 * change order's credits are meant to be negative. Lines with no amount are left out of the report
 * and named in `notPriced`, so a reconciliation shows them as missing instead of as zero.
 */
export function pricedDeltaToCostReport(priced: PricedDelta, input: PricedDeltaReportInput): PricedDeltaReport {
  if (priced.source.currency !== input.scope.currency) {
    throw new Error(`The change order is priced in ${priced.source.currency}, not ${input.scope.currency}. Match currencies before converting it to a cost report.`);
  }
  const seenLine = new Map<string, number>();
  const lines: CostReportLine[] = priced.lines.map((row, index) => {
    const mapped = input.lineMap?.[row.label];
    const category = mapped?.category ?? clean(row.group);
    const baseLine = mapped?.line ?? clean(row.label);
    const pairKey = `${category}\u0000${baseLine}`;
    const occurrence = (seenLine.get(pairKey) ?? 0) + 1;
    seenLine.set(pairKey, occurrence);
    const line = occurrence === 1 ? baseLine : `${baseLine} #${occurrence}`;
    return {
      category,
      line,
      sourceLine: `${clean(priced.source.id)}:line ${index + 1}`,
      amount: money(row.amount.minor, row.amount.currency),
      quantity: row.quantity,
      unit: row.per,
      unitRate: money(row.unitRate.minor, row.unitRate.currency),
      ...(row.amount.minor < 0 || row.quantity < 0 ? { deduction: true as const } : {}),
      ...(mapped?.evidence ? { evidence: mapped.evidence } : {}),
    };
  });
  const report: CostReport = { id: input.id, revision: input.revision, kind: input.kind, scope: input.scope, lines };
  const notPriced: PricedDeltaLineLeftOut[] = [
    ...priced.noRate.map((row) => ({ reason: "no_rate" as const, ...(row.work ? { work: row.work } : {}), group: row.group, label: row.label })),
    ...priced.unchanged.map((row) => ({ reason: "unchanged" as const, ...(row.work ? { work: row.work } : {}), group: row.group, label: row.label })),
    ...(priced.existing ?? []).map((row) => ({ reason: "existing" as const, group: row.group, label: row.label })),
  ];
  return { report, digest: costReportDigest(report), notPriced };
}
