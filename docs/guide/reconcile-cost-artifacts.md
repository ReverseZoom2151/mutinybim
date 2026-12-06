# Reconcile retained budget and estimate artifacts

Use the local CLI to compare a retained structured budget, detailed estimate and separate documentary approval assertion. The command checks exact source bytes before comparing anything. It does not authenticate a signature, confer approval, choose currencies or rates, or read the PDFs and workbooks from which a structured export may originate.

```sh
mutiny reconcile-cost-artifacts --selection selection.json --budget budget.json --estimate estimate.json --assertion assertion.json --json
```

Retain the source digests independently and give the selection `schema: "cost-artifact-selection/v1"`, `budgetDigest`, `estimateDigest`, `assertionDigest` and `roundingTolerance`. Write amounts as `{ "minor": 1, "currency": "EUR" }`, using signed whole minor units. Use `minor: 0` for exact numeric comparison. Supply full lowercase SHA-256, SHA-384 or SHA-512 digests with their algorithm prefix.

Both originals use `schema: "cost-structured-artifact/v1"`, a `report` and `publishedTotals`. The report uses the native `CostReport` shape. Its identity is `id`, `revision`, `kind` and `scope` (`projectId`, `scopeId`, `basis`, `currency`). `kind` is `approved_budget` for the budget and `detail_estimate` for the estimate. Add only leaf amounts to `report.lines`. Give each line its `category`, `line`, exact `sourceLine`, and signed `amount`. Use the same explicit grouping keys for corresponding rows. Keep the published overall and category amounts separate so they cannot be double-counted.

```json
{
  "overall": { "sourceLine": "E.11", "amount": { "minor": 9700, "currency": "EUR" } },
  "categories": [{ "category": "Building", "sourceLine": "E.9", "amount": { "minor": 9692, "currency": "EUR" } }]
}
```

The assertion uses `schema: "cost-budget-approval-assertion/v1"`, `assertionId`, `budgetDigest`, `budgetId`, `revision`, the exact budget `scope`, and the documented `status` (`approved_in_record` or `superseded_in_record`). It is a record supplied by the operator, not proof the issuer is authorized. An assertion for an earlier revision or different bytes is not carried forward.

The report distinguishes missing lines, material differences and amounts within the declared rounding tolerance. It checks each published source subtotal against the additive rows and keeps offsetting category disagreements visible even if the overall estimates balance. A different currency is never normalized. Keep the returned SHA-512 `basisDigest` with the reviewed inputs and use `--receipt` on replay. A stale reported basis or unresolved comparison returns nonzero. The command does not edit the source or publish the report.
