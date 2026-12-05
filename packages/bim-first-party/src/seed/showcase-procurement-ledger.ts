// SPDX-License-Identifier: Apache-2.0
import { costReportDigest, procurementPlanDigest, reviewProcurementLedger, type Command, type CostReport, type ProcurementPlan } from "@permitzip/bim-kernel";

/** Synthetic report on a review sheet, not a fictional physical project asset. */
export function showcaseProcurementLedger(modelId: string): readonly Command[] {
  const budget: CostReport = { id: "demo-workshop-budget", revision: "01", kind: "approved_budget",
    scope: { projectId: modelId, scopeId: "demo-workshop", basis: "direct example costs", currency: "USD" }, lines: [
      { sourceLine: "Budget!8", category: "Testing", line: "Factory testing", amount: { minor: 13000, currency: "USD" } },
    ] };
  const estimate: CostReport = { ...budget, id: "demo-workshop-estimate", revision: "02", kind: "detail_estimate",
    lines: [{ ...budget.lines[0]!, sourceLine: "Estimate!14", amount: { minor: 12500, currency: "USD" } }] };
  const budgetPin = { report: budget, digest: costReportDigest(budget) }, estimatePin = { report: estimate, digest: costReportDigest(estimate) };
  const plan: ProcurementPlan = {
    format: "mutiny-procurement-plan/v1", id: "demo-workshop-plan", revision: "01", priorReceiptId: null,
    budgetDigest: budgetPin.digest, estimateDigest: estimatePin.digest,
    schedule: { id: "demo-calendar", revision: "01", digest: budgetPin.digest },
    entries: [{
      itemKey: "factory-test", name: "Factory testing", category: "Testing", budgetLine: "Factory testing", estimateLine: "Estimate!14",
      source: { id: "demo-offer", revision: "01", digest: estimatePin.digest, sourceLine: "Offer!6" }, exclusionReason: "Workshop activity with no project geometry.",
      plannedEvent: { eventId: "test-witness", sourceLine: "Schedule!4", description: "Witness factory testing", date: { timing: "planned", date: "2027-01-21" } },
    }],
  };
  const first = reviewProcurementLedger(budgetPin, estimatePin, { plan, digest: procurementPlanDigest(plan) });
  const next: ProcurementPlan = { ...plan, revision: "02", priorReceiptId: first.receiptId, schedule: { ...plan.schedule, revision: "02" },
    entries: [{ ...plan.entries[0]!, plannedEvent: { ...plan.entries[0]!.plannedEvent, date: { timing: "estimated_window", earliest: "2027-02-01", latest: "2027-02-05" } } }] };
  const review = reviewProcurementLedger(budgetPin, estimatePin, { plan: next, digest: procurementPlanDigest(next) }, first);
  const row = review.rows[0]!;
  const sheet = "sheet-g903-procurement-review";
  return [
    { type: "create_sheet", sheetId: sheet, number: "G-903", name: "Procurement-only review", group: "General", sortOrder: 903 },
    { type: "create_text_note", itemId: "note-g903-evidence", ownerId: sheet, at: { x: 65, y: 145 }, width: 580, textSize: 4.5, paragraphs: [
      { runs: [{ text: "PROCUREMENT-ONLY REVIEW · SYNTHETIC SHOWCASE ONLY", bold: true }] },
      { runs: [{ text: `${row.name} · ${row.itemKey} · ${row.standing}. Budget ${row.budget.sourceLine}; estimate ${row.estimate.sourceLine}; authorized example link ${row.source.sourceLine}.` }] },
      { runs: [{ text: `Schedule ${review.schedule.revision} · ${row.event.sourceLine}. Date evidence changed; the same planned event remains in the ledger.` }] },
      { runs: [{ text: "Excluded from design and sheet issue scope. No model geometry, commercial amounts, completion or payment is represented here." }] },
    ] },
  ];
}
