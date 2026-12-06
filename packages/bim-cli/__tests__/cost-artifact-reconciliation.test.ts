/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { runMutiny } from "../src/cli";

const encode = (s: string) => new TextEncoder().encode(s);
const json = (v: unknown) => encode(JSON.stringify(v));
const hash = (bytes: Uint8Array, alg: string) => `${alg}:${createHash(alg).update(bytes).digest("hex")}`;
const amount = (minor: number, currency = "EUR") => ({ minor, currency });
const scope = { projectId: "synthetic-budget", scopeId: "phase-a", basis: "tax-exclusive", currency: "EUR" };
const line = (category: string, line: string, row: string, minor: number) => ({ category, line, sourceLine: row, amount: amount(minor) });
const total = (sourceLine: string, minor: number) => ({ sourceLine, amount: amount(minor) });
const budget = {
  schema: "cost-structured-artifact/v1", report: { id: "budget-a", revision: "B1", kind: "approved_budget", scope,
    lines: [line("Building", "Frame", "B.4", 10000), line("Building", "Credit", "B.5", -300), line("Ground", "Survey", "B.8", 500)] },
  publishedTotals: { categories: [{ category: "Building", ...total("B.6", 9700) }, { category: "Ground", ...total("B.9", 500) }], overall: total("B.11", 10200) },
};
const estimate = {
  schema: "cost-structured-artifact/v1", report: { id: "estimate-a", revision: "E1", kind: "detail_estimate", scope,
    lines: [line("Building", "Frame", "E.4", 10001), line("Building", "Credit", "E.5", -320), line("Building", "Extra", "E.6", 10)] },
  publishedTotals: { categories: [{ category: "Building", ...total("E.9", 9692) }], overall: total("E.11", 9700) },
};
const assertion = {
  schema: "cost-budget-approval-assertion/v1", assertionId: "synthetic-record-a", budgetDigest: hash(json(budget), "sha384"),
  budgetId: budget.report.id, revision: budget.report.revision, scope, status: "approved_in_record",
};

async function open(input: { budget?: Uint8Array; estimate?: Uint8Array; assertion?: Uint8Array; pinBudget?: string; receipt?: string } = {}) {
  const first = input.budget ?? json(budget), second = input.estimate ?? json(estimate), record = input.assertion ?? json(assertion);
  const selection = json({ schema: "cost-artifact-selection/v1", budgetDigest: input.pinBudget ?? hash(first, "sha384"),
    estimateDigest: hash(second, "sha256"), assertionDigest: hash(record, "sha512"), roundingTolerance: amount(1) });
  const artifacts = new Map([["scope.json", selection], ["budget.json", first], ["estimate.json", second], ["approval.json", record]]);
  let out = "", err = "";
  const reads: string[] = [];
  const code = await runMutiny(["reconcile-cost-artifacts", "--selection", "scope.json", "--budget", "budget.json", "--estimate", "estimate.json",
    "--assertion", "approval.json", ...(input.receipt ? ["--receipt", input.receipt] : []), "--json"], {
    repoRoot: ".", readFile: async () => { throw new Error("Unscoped file read"); },
    readFileIfExists: async (name) => { reads.push(name); return artifacts.get(name) ?? null; },
    writeFile: async () => { throw new Error("The retained reports must not be modified"); }, stdout: (s) => { out += s; }, stderr: (s) => { err += s; },
  });
  return { code, report: out ? JSON.parse(out) : null, err, reads };
}

it("keeps independent published totals, signed credits, rounding and missing lines on the exact retained source", async () => {
  const result = await open();
  expect(result).toMatchObject({ code: 1, report: { purpose: "documentary_reference_only_no_approval", standing: "not_replayed",
    budgetAssertion: { matchesExactBudget: true, issuerIdentity: "not_authenticated" },
    comparison: { lines: [
      { line: "Credit", status: "material_difference", difference: { minor: -20 } },
      { line: "Extra", status: "missing_budget", difference: null },
      { line: "Frame", status: "within_rounding", difference: { minor: 1 } },
      { line: "Survey", status: "missing_estimate", difference: null },
    ], overall: { budget: { minor: 10200 }, estimate: { minor: 9691 }, netStatus: "incomplete", missingLines: 2, materialLines: 1 } },
    published: { budget: { overall: { status: "match", computed: { minor: 10200 } } }, estimate: {
      categories: [{ category: "Building", status: "within_rounding", delta: { minor: 1 } }],
      overall: { status: "material_difference", computed: { minor: 9691 }, reported: { minor: 9700 }, delta: { minor: 9 } },
    } },
  } });
  expect(result.reads).toEqual(["scope.json", "budget.json", "estimate.json", "approval.json"]);
  expect(result.report.basisDigest).toMatch(/^sha512:[a-f0-9]{128}$/);
  expect(await open({ receipt: result.report.basisDigest })).toMatchObject({ code: 1, report: { standing: "matches_review" } });
  const cleanEstimate = { ...estimate, report: { ...estimate.report, lines: budget.report.lines.map((l) => ({ ...l, sourceLine: l.sourceLine.replace("B.", "E.") })) },
    publishedTotals: { categories: [{ category: "Building", ...total("E.6", 9700) }, { category: "Ground", ...total("E.9", 500) }], overall: total("E.11", 10200) } };
  expect(await open({ estimate: json(cleanEstimate) })).toMatchObject({ code: 0, report: { unresolved: false, comparison: { overall: { netStatus: "match" } } } });
});

it("refuses raw document substitution, inherited approval for a new budget, conflicting subtotal rows and mismatched currencies", async () => {
  const whitespace = encode(JSON.stringify(budget, null, 2));
  expect(await open({ budget: whitespace, pinBudget: assertion.budgetDigest })).toMatchObject({ code: 1, report: null,
    err: "The exact budget artifact bytes differ from the independently retained digest." });
  const previous = await open();
  const changedBudget = json({ ...budget, report: { ...budget.report, revision: "B2" } });
  const inherited = await open({ budget: changedBudget, receipt: previous.report.basisDigest });
  expect(inherited).toMatchObject({ code: 1, report: { standing: "review_stale", budgetAssertion: { matchesExactBudget: false } } });
  const authorized = { ...assertion, assertionId: "synthetic-record-b", budgetDigest: hash(changedBudget, "sha384"), revision: "B2" };
  expect(await open({ budget: changedBudget, assertion: json(authorized) })).toMatchObject({ code: 1,
    report: { standing: "not_replayed", budgetAssertion: { matchesExactBudget: true }, comparison: { budget: { revision: "B2" } } } });
  const wrongCurrency = json({ ...estimate, report: { ...estimate.report, scope: { ...scope, currency: "USD" } } });
  expect(await open({ estimate: wrongCurrency })).toMatchObject({ code: 1, report: null, err: "Budget and estimate use different currencies. No exchange rate is applied." });
  const duplicated = json({ ...estimate, publishedTotals: { ...estimate.publishedTotals, overall: total("E.4", 9700) } });
  expect(await open({ estimate: duplicated })).toMatchObject({ code: 1, report: null,
    err: "Keep each reported subtotal and source location distinct from the additive cost lines." });
});

it("keeps offsetting category differences visible even when the overall balances and each line is within tolerance", async () => {
  const first = { ...budget, report: { ...budget.report, lines: [line("A", "1", "B.4", 100), line("A", "2", "B.5", 100),
    line("B", "1", "B.8", 100), line("B", "2", "B.9", 100)] }, publishedTotals: {
    categories: [{ category: "A", ...total("B.6", 200) }, { category: "B", ...total("B.10", 200) }], overall: total("B.11", 400),
  } };
  const second = { ...estimate, report: { ...estimate.report, lines: [line("A", "1", "E.4", 101), line("A", "2", "E.5", 101),
    line("B", "1", "E.8", 99), line("B", "2", "E.9", 99)] }, publishedTotals: {
    categories: [{ category: "A", ...total("E.6", 202) }, { category: "B", ...total("E.10", 198) }], overall: total("E.11", 400),
  } };
  const result = await open({ budget: json(first), estimate: json(second), assertion: json({ ...assertion, budgetDigest: hash(json(first), "sha384") }) });
  expect(result).toMatchObject({ code: 1, report: { unresolved: true, budgetAssertion: { matchesExactBudget: true }, comparison: {
    overall: { netStatus: "match", materialLines: 0, missingLines: 0 }, categories: [
      { category: "A", netStatus: "material_difference", difference: { minor: 2 } }, { category: "B", netStatus: "material_difference", difference: { minor: -2 } },
    ],
  } } });
});
