// SPDX-License-Identifier: Apache-2.0
import { costReportDigest, procurementPlanDigest, reconcileCostReports, reviewProcurementLedger,
  type PinnedCostReport, type PinnedProcurementPlan, type ProcurementLedger } from "@permitzip/bim-kernel";

export type { CostComparisonStatus, CostLineComparison, CostReconciliation, CostReport, CostReportLine, CostReportScope, CostRollup, PinnedCostReport } from "@permitzip/bim-kernel";
export type { PinnedProcurementPlan, ProcurementLedger, ProcurementPlan } from "@permitzip/bim-kernel";
export type { MoneyAmount } from "@permitzip/bim-units";

/** Inspect only the caller's pinned reports. No automatic access to cost sources, model edits, or publication. */
export const cost = {
  reportDigest: costReportDigest, reconcile: reconcileCostReports, procurementPlanDigest,
  reviewProcurement(budget: PinnedCostReport, estimate: PinnedCostReport, map: PinnedProcurementPlan, previous?: ProcurementLedger) {
    return reviewProcurementLedger(structuredClone(budget), structuredClone(estimate), structuredClone(map), previous ? structuredClone(previous) : undefined);
  },
};
