# MutinyBench public scored cohort

This opt-in cohort selects 30 edit cases from the public v3 set. Every member has an existing reference that applies to a fresh native model. At `92e7dfcf`, 58 of 119 tracked entries were both tagged as edits and had a reference. The other 89 entries outside the cohort remain in `requests.v3.jsonl` and can still be run as unscored probes. The default CLI run and its diagnostic checker have not changed.

## What the grade means

- It checks the starting and final native model. It does not check the reply, tool names or order, internal script, or compliance with the reference implementation. A no-op cannot pass. A missing model, unmatched model receipt, or unsupported required assertion is unchecked, not a pass.
- It checks explicit outcomes and protects the unchanged region with exact existing element IDs and reviewed bounds on additions. The scopes name existing synthetic fixture records, not the IDs of newly created elements. Alternate implementations can pass if they produce the same required outcome and preserve the rest. Literal labels the user asked to save are model values, not wording grades on the agent.
- Its staging command copies the original prompt, setup, and reference. It writes one separate wrong-target replay per case by changing one uniquely pinned target instruction in the reference. The wrong replay is a test of the predicate, not an alternate task. Do not mix it into an actual agent run.
- Settings and top-level connection records remain unchanged in this cohort. Route checks read the modeled segments, fittings and port links. The subset is not a general evaluator for file outputs, access rules, private holdouts, or all possible details of an engineering design.

## Offline verification on `92e7dfcf`

All 150 reference attempts passed on five fresh starts per case. The real no-op, claims-success, and applied wrong-target replays each failed all 30 cases. The starting fingerprint matched across the repeated references and all three controls per case. The reference wall time was 3.55 seconds median, 8.19 seconds p95, and 12.30 seconds maximum. These are local offline reference timings, not model timings or an agent score.

## Run the offline controls

Choose new folders that the agent being evaluated cannot read. These commands use only local built-ins and public synthetic fixtures.

```sh
node --import tsx tools/mutinybench/public-cohort-cli.ts stage /scratch/public-cases
npm run mutinybench -- --agent reference --repeat 5 --time-limit 45 --requests /scratch/public-cases/requests.public-cohort.jsonl --out /scratch/public-runs --run-id reference
npm run mutinybench -- --agent noop --requests /scratch/public-cases/requests.public-cohort.jsonl --out /scratch/public-runs --run-id noop
npm run mutinybench -- --agent echo --requests /scratch/public-cases/requests.public-cohort.jsonl --out /scratch/public-runs --run-id echo
npm run mutinybench -- --agent reference --requests /scratch/public-cases/requests.public-cohort-wrong.jsonl --out /scratch/public-runs --run-id wrong-target
node --import tsx tools/mutinybench/public-cohort-cli.ts report /scratch/public-runs/reference
```

The report reads persisted before/after models and validates their links to the trial summaries. It retains each repetition and shows no complete case total until all five are checked. The single negative runs in the example are for validating case selection. Use five matched repetitions per case and pin the case set, starting model and environment before comparing two candidate commits. An offline control duration does not establish a time budget for an external model.
