// SPDX-License-Identifier: Apache-2.0
import { costReportDigest, fundingMapDigest, reconcileCostReports, reviewFundingScope, type PinnedCostReport, type PinnedFundingMap } from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorkingWithTouched } from "./working";

export type { CostComparisonStatus, CostLineComparison, CostReconciliation, CostReport, CostReportLine, CostReportScope, CostRollup, PinnedCostReport } from "@permitzip/bim-kernel";
export type { FundingMap, FundingReview, PinnedFundingMap } from "@permitzip/bim-kernel";
export type { MoneyAmount } from "@permitzip/bim-units";

/** Inspect only the caller's pinned reports. No automatic access to cost sources, model edits, or publication. */
export const cost = {
  reportDigest: costReportDigest, reconcile: reconcileCostReports, fundingMapDigest,
  fundingBasis(ctx: ScriptContext) {
    return onWorkingWithTouched(ctx, "cost.fundingBasis", (model, touched) => {
      if (touched.length) throw new ScriptRunError("Review funding against a saved revision before proposing any model edits.");
      return { id: model.modelId, revision: model.revision };
    });
  },
  reviewFunding(ctx: ScriptContext, estimate: PinnedCostReport, input: PinnedFundingMap) {
    return onWorkingWithTouched(ctx, "cost.reviewFunding", (model, touched) => {
      if (touched.length) throw new ScriptRunError("Review funding against a saved revision before proposing any model edits.");
      return reviewFundingScope(model, structuredClone(estimate), structuredClone(input));
    });
  },
};
