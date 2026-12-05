// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { reconcileCostReports, type PinnedCostReport } from "./reconciliation";

const label = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const source = z.strictObject({ id: label, revision: label, digest, sourceLine: label });
const event = z.discriminatedUnion("timing", [
  z.strictObject({ timing: z.literal("planned"), date: z.iso.date() }),
  z.strictObject({ timing: z.literal("estimated_window"), earliest: z.iso.date(), latest: z.iso.date() }),
  z.strictObject({ timing: z.literal("not_scheduled") }),
]);
const planSchema = z.strictObject({
  format: z.literal("mutiny-procurement-plan/v1"), id: label, revision: label, priorReceiptId: digest.nullable(),
  budgetDigest: digest, estimateDigest: digest, schedule: z.strictObject({ id: label, revision: label, digest }),
  entries: z.array(z.strictObject({ itemKey: label, name: label, category: label, budgetLine: label, estimateLine: label,
    source, exclusionReason: label, plannedEvent: z.strictObject({ eventId: label, sourceLine: label, description: label, date: event }),
  })).max(150),
});
export type ProcurementPlan = z.input<typeof planSchema>;
export type PinnedProcurementPlan = { readonly plan: ProcurementPlan; readonly digest: string };
const hash = (value: object) => payloadDigest(canonicalBytes(value));
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const budgetKey = (category: string, line: string) => JSON.stringify([category, line]);

export function procurementPlanDigest(sourcePlan: ProcurementPlan): string {
  return hash(planSchema.parse(sourcePlan));
}

type ProcurementIdentity = { readonly itemKey: string; readonly category: string; readonly budgetLine: string; readonly eventId: string; readonly omitted: boolean };
type PreviousProcurementLedger = { readonly receiptId: string; readonly format: "mutiny-procurement-ledger/v1";
  readonly plan: { readonly id: string; readonly revision: string; readonly digest: string };
  readonly scope: { readonly projectId: string; readonly scopeId: string; readonly basis: string; readonly currency: string };
  readonly schedule: { readonly id: string };
  readonly identity: readonly ProcurementIdentity[];
};

/** Re-open two exact cost inputs and a separately retained planning map without any model geometry, issue state or payment flow. */
export function reviewProcurementLedger(budget: PinnedCostReport, estimate: PinnedCostReport, input: PinnedProcurementPlan, previous?: PreviousProcurementLedger) {
  const plan = planSchema.parse(input.plan);
  if (hash(plan) !== input.digest) throw new Error("The authored procurement map no longer matches its retained pin.");
  if (plan.budgetDigest !== budget.digest || plan.estimateDigest !== estimate.digest) throw new Error("Use the exact budget and estimate named by the procurement plan.");
  const comparison = reconcileCostReports(budget, estimate, { roundingTolerance: { minor: 0, currency: budget.report.scope.currency } });
  if (comparison.lines.length > 500) throw new Error("Review at most 500 budget lines in one procurement ledger.");
  if ((previous?.receiptId ?? null) !== plan.priorReceiptId) throw new Error("Supply the exact previous procurement ledger named in this revision.");
  if (previous) {
    const { receiptId, ...body } = previous;
    if (previous.format !== "mutiny-procurement-ledger/v1" || hash(body) !== receiptId || hash(previous.scope) !== hash(comparison.scope)
      || previous.plan.id !== plan.id || previous.plan.revision === plan.revision || previous.schedule.id !== plan.schedule.id || previous.identity.length > 300) {
      throw new Error("The previous ledger changed or belongs to a different project, schedule, or reporting scope.");
    }
  }
  const byBudget = new Map(comparison.lines.map((line) => [budgetKey(line.category, line.line), line]));
  const priorByItem = new Map(previous?.identity.map((entry) => [entry.itemKey, entry]) ?? []);
  const seen = new Set<string>(), seenEstimate = new Set<string>(), seenEvents = new Set<string>();
  const identity: ProcurementIdentity[] = [];
  const rows = [...plan.entries].sort((a, b) => order(a.itemKey, b.itemKey)).map((entry) => {
    if (seen.has(entry.itemKey) || seenEstimate.has(entry.estimateLine) || seenEvents.has(entry.plannedEvent.eventId)) {
      throw new Error("Use distinct stable item keys, estimate rows and event IDs for procurement-only entries.");
    }
    seen.add(entry.itemKey);
    seenEstimate.add(entry.estimateLine);
    seenEvents.add(entry.plannedEvent.eventId);
    const line = byBudget.get(budgetKey(entry.category, entry.budgetLine));
    const detail = line?.estimate?.rows.find((row) => row.sourceLine === entry.estimateLine);
    if (!line?.budget || !detail) throw new Error(`The exact budget and estimate sources do not contain ${entry.itemKey}.`);
    if (line.budget.objectIds?.length || detail.objectIds?.length) throw new Error(`Procurement-only item ${entry.itemKey} must not be assigned to any native model record.`);
    const date = entry.plannedEvent.date;
    if (date.timing === "estimated_window" && date.earliest > date.latest) throw new Error("An estimated event window ends before it starts.");
    const before = priorByItem.get(entry.itemKey);
    if (before && (before.category !== entry.category || before.budgetLine !== entry.budgetLine || before.eventId !== entry.plannedEvent.eventId)) {
      throw new Error(`Item ${entry.itemKey} cannot silently switch its budget or schedule identity. Keep its references or declare a new item.`);
    }
    identity.push({ itemKey: entry.itemKey, category: entry.category, budgetLine: entry.budgetLine, eventId: entry.plannedEvent.eventId, omitted: false });
    const standing = !before ? "new" : before.omitted ? "restored" : "retained";
    return {
      itemKey: entry.itemKey, name: entry.name, source: entry.source,
      budget: { category: entry.category, line: entry.budgetLine, sourceLine: line.budget.sourceLine, amount: line.budget.amount },
      estimate: { sourceLine: detail.sourceLine, amount: detail.amount }, event: entry.plannedEvent,
      scope: { geometry: false as const, design: false as const, sheets: false as const, reason: entry.exclusionReason },
      standing,
    };
  });
  for (const [key, record] of priorByItem) if (!seen.has(key)) identity.push({ ...record, omitted: true });
  if (identity.length > 300) throw new Error("This ledger exceeds its retained procurement identity limit.");
  identity.sort((a, b) => order(a.itemKey, b.itemKey));
  const body = {
    format: "mutiny-procurement-ledger/v1" as const, scope: comparison.scope,
    plan: { id: plan.id, revision: plan.revision, digest: input.digest },
    sources: { budget: comparison.budget, estimate: comparison.estimate }, schedule: plan.schedule,
    priorReceiptId: plan.priorReceiptId, rows, identity, omitted: identity.filter((record) => record.omitted).map((record) => record.itemKey),
    limits: ["Procurement-only rows have no geometry and are excluded from design and sheet scope.",
      "Dates are planning evidence, not completed milestones or payable obligations. Budget and estimate amounts remain their original separate sources."],
  };
  return { ...body, receiptId: hash(body) };
}
export type ProcurementLedger = ReturnType<typeof reviewProcurementLedger>;
