// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalBytes, CONTENT_DIGEST_RE, costReportDigest, parseDigest, reconcileCostReports, type CostReport, type CostReportScope } from "@permitzip/bim-kernel";
import { isCurrencyCode, money, type MoneyAmount } from "@permitzip/bim-units";
import { z } from "zod";

const text = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const currency = z.string().refine(isCurrencyCode);
const amount = z.strictObject({ minor: z.number().int().safe(), currency });
const digest = z.string().regex(CONTENT_DIGEST_RE);
const scope = z.strictObject({ projectId: text, scopeId: text, basis: text, currency });
const publisherTotal = z.strictObject({ sourceLine: text, amount });
const selectionSchema = z.strictObject({ schema: z.literal("cost-artifact-selection/v1"), budgetDigest: digest, estimateDigest: digest,
  assertionDigest: digest, roundingTolerance: amount.refine((value) => value.minor >= 0) });
const assertionSchema = z.strictObject({ schema: z.literal("cost-budget-approval-assertion/v1"), assertionId: text,
  budgetDigest: digest, budgetId: text, revision: text, scope, status: z.enum(["approved_in_record", "superseded_in_record"]) });
const artifactSchema = z.strictObject({ schema: z.literal("cost-structured-artifact/v1"),
  // The actual cost report shape and rules are owned by the kernel. Bound the raw rows before handing it over.
  report: z.custom<CostReport>((value) => !!value && typeof value === "object" && "lines" in value && Array.isArray(value.lines) && value.lines.length <= 5000),
  publishedTotals: z.strictObject({ overall: publisherTotal.optional(), categories: z.array(publisherTotal.extend({ category: text })).max(300) }),
});

export class CostArtifactError extends Error {}

function exactDigest(bytes: Uint8Array, pin?: string): string {
  const parsed = pin === undefined ? null : parseDigest(pin);
  if (pin !== undefined && (!parsed || !CONTENT_DIGEST_RE.test(pin))) throw new CostArtifactError("Use an exact retained SHA-256, SHA-384 or SHA-512 digest.");
  const alg = parsed?.alg ?? "sha512";
  return `${alg}:${createHash(alg).update(bytes).digest("hex")}`;
}

function read<T>(schema: z.ZodType<T>, bytes: Uint8Array, label: string, pin?: string): T {
  if (!bytes.byteLength || bytes.byteLength > 4 * 1024 * 1024) throw new CostArtifactError(`Choose a nonempty ${label} file smaller than 4 MiB.`);
  if (pin && exactDigest(bytes, pin) !== pin) throw new CostArtifactError(`The exact ${label} bytes differ from the independently retained digest.`);
  try { return schema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))); }
  catch { throw new CostArtifactError(`The ${label} uses an unsupported structured evidence shape.`); }
}

function sameScope(a: CostReportScope, b: CostReportScope): boolean {
  return a.projectId === b.projectId && a.scopeId === b.scopeId && a.basis === b.basis && a.currency === b.currency;
}

function checkPublished(source: z.infer<typeof artifactSchema>, computed: ReadonlyMap<string, MoneyAmount>, overall: MoneyAmount, tolerance: MoneyAmount) {
  const categories = new Map(source.publishedTotals.categories.map((row) => [row.category, row]));
  const sourceLines = [...source.report.lines.map(({ sourceLine }) => sourceLine), ...source.publishedTotals.categories.map(({ sourceLine }) => sourceLine),
    ...(source.publishedTotals.overall ? [source.publishedTotals.overall.sourceLine] : [])];
  if (categories.size !== source.publishedTotals.categories.length || new Set(sourceLines).size !== sourceLines.length) {
    throw new CostArtifactError("Keep each reported subtotal and source location distinct from the additive cost lines.");
  }
  function compare(reported: z.infer<typeof publisherTotal> | undefined, actual: MoneyAmount | undefined) {
    const delta = reported && actual && reported.amount.currency === actual.currency ? money(reported.amount.minor - actual.minor, actual.currency) : null;
    return { sourceLine: reported?.sourceLine ?? null, reported: reported?.amount ?? null, computed: actual ?? null,
      delta, status: !reported ? "not_published" : !actual ? "no_additive_rows" : !delta ? "different_currency" : delta.minor === 0 ? "match" :
        Math.abs(delta.minor) <= tolerance.minor ? "within_rounding" : "material_difference" };
  }
  return { categories: [...new Set([...computed.keys(), ...categories.keys()])].sort().map((category) =>
    ({ category, ...compare(categories.get(category), computed.get(category)) })), overall: compare(source.publishedTotals.overall, overall) };
}

/** Review retained structured cost originals and a documentary assertion, not a signature or approval decision. */
export function reconcileCostArtifacts(files: { selection: Uint8Array; budget: Uint8Array; estimate: Uint8Array; assertion: Uint8Array }, reviewed?: string) {
  const selection = read(selectionSchema, files.selection, "selection");
  const budget = read(artifactSchema, files.budget, "budget artifact", selection.budgetDigest);
  const estimate = read(artifactSchema, files.estimate, "estimate artifact", selection.estimateDigest);
  const assertion = read(assertionSchema, files.assertion, "approval assertion", selection.assertionDigest);
  const first = { report: budget.report, digest: costReportDigest(budget.report) };
  const second = { report: estimate.report, digest: costReportDigest(estimate.report) };
  const result = reconcileCostReports(first, second, { roundingTolerance: selection.roundingTolerance });
  const budgetCategories = new Set(budget.report.lines.map(({ category }) => category));
  const estimateCategories = new Set(estimate.report.lines.map(({ category }) => category));
  const budgetTotals = checkPublished(budget, new Map(result.categories.filter(({ category }) => budgetCategories.has(category)).map(({ category, budget }) => [category, budget])),
    result.overall.budget, result.roundingTolerance);
  const estimateTotals = checkPublished(estimate, new Map(result.categories.filter(({ category }) => estimateCategories.has(category)).map(({ category, estimate }) => [category, estimate])),
    result.overall.estimate, result.roundingTolerance);
  const assertionMatchesBudget = assertion.budgetDigest === selection.budgetDigest && assertion.budgetId === result.budget.id &&
    assertion.revision === result.budget.revision && sameScope(assertion.scope, result.scope);
  const basisDigest = exactDigest(canonicalBytes({ selection, result, budgetTotals, estimateTotals, assertionMatchesBudget }), reviewed);
  const standing = reviewed === undefined ? "not_replayed" : basisDigest === reviewed ? "matches_review" : "review_stale";
  const reportedTotals = [...budgetTotals.categories, budgetTotals.overall, ...estimateTotals.categories, estimateTotals.overall];
  return { schema: "cost-artifact-reconciliation/v1", purpose: "documentary_reference_only_no_approval", standing, basisDigest,
    rawPins: { budget: selection.budgetDigest, estimate: selection.estimateDigest, assertion: selection.assertionDigest },
    budgetAssertion: { assertionId: assertion.assertionId, citedStatus: assertion.status, matchesExactBudget: assertionMatchesBudget, issuerIdentity: "not_authenticated" },
    comparison: result, published: { budget: budgetTotals, estimate: estimateTotals },
    unresolved: standing === "review_stale" || !assertionMatchesBudget || assertion.status !== "approved_in_record" || result.overall.missingLines > 0 ||
      result.overall.materialLines > 0 || result.overall.netStatus === "material_difference" || result.categories.some(({ netStatus }) => netStatus === "material_difference") ||
      reportedTotals.some(({ status }) => status !== "match" && status !== "within_rounding") };
}
