# Formal verification pilots

These are opt-in developer checks. They do not change the editor, add MCP tools, gate a release, grade an agent, or certify a building. Use Station 9 for checks against a known building and MutinyBench for agent evaluations.

## Relational checks (#4 and #9)

Get the standalone [Alloy 6.2.0 release jar](https://github.com/AlloyTools/org.alloytools.alloy/releases/tag/v6.2.0) and Java 17 or newer. The checkout does not install or include either. The runner checks the release jar's SHA-256 and uses its SAT4J solver. No network is needed for a run.

```text
node tools/formal-verification/run-alloy.mjs --jar path/to/org.alloytools.alloy.dist.jar --out path/to/new-evidence-directory
node tools/formal-verification/report.mjs --json path/to/new-evidence-directory/evidence.json
node --test tools/formal-verification/report.test.mjs
```

The output directory must not already exist. Each model gets a copy of the exact spec that ran, the raw solver receipts, and any satisfying examples. Checks expecting no counterexample are separate from witnesses of reachable behaviors and tests that deliberately weaken a rule. The tool exits nonzero for an unexpected result or a runner error.

- **Opening hosts.** In a pair of finite snapshots, three edit contracts require remaining editable openings to have one active host wall. Cascade deletion removes the dependants, a split may rehost them on either replacement, and an editable import must resolve the host. A linked or refused opening does not count as editable. A separate witness exercises each transition and each deliberately broken version. The model says nothing about where the opening should sit geometrically. Compare `packages/bim-kernel/src/hosting` and `packages/bim-kernel/src/import/rules.ts` for the live code.
- **Sharing.** The model checks listing of model and note data at the editor, history, and assistant projection boundary. Model rights require an owner, direct grant, or team grant scoped to the exact model. A branch relation or linked reference does not itself grant anything. Two hypothetical private-note policies are explicit model inputs, one based on named recipients and one based on the model's organization. A named recipient or organization member still needs model access. The model does **not** make either policy the product default. It checks a single atomic change of grants, not session caches or eventual revocation in deployed code. The separate hosted sharing test in #440 can help validate the model-grant assumption, but does not check note visibility.

## Claim registry and positive controls (#96 and #100)

The eleven pilot claims are registered in [claims.json](claims.json), with stable IDs, responsible product areas, intended code boundaries, and expected methods. Each listed assertion has a positive witness requirement. The registry rejects duplicate IDs, missing scope and boundaries, and an assertion with no witness definition. A named owner is the responsible area for review, not an assignment.

The reporter checks the witness artifact bytes after checking their declared hashes. A bounded Alloy assertion needs a satisfying run from the same model, packet, and scope. A TLC witness needs the corresponding reached predicate and matching model and configuration, apart from the checked invariants. Test and fixture assertions need their named positive outcomes, such as a parsed replay, an executed TAP subtest, or a passing IDS case with at least one applicable occurrence. Passing mutation controls are not witnesses. The sharing model includes explicit nonempty witnesses for isolation of branch and linked references, and for identical visible results on two surfaces.

A missing, skipped, empty, or mismatched witness leaves the registered assertion **not checked**. The report lists the missing controls. The original sharing packet predates two witnesses and must be replaced with a fresh Alloy packet to pass the stricter report. A positive control makes the claim non-vacuous in the checked scope. It does not authenticate the producer or broaden that scope.
## Evidence report (#11)

Supply any number of `mutinybim-verification/v1` JSON packets from actual runs. Each packet names the source Git revision and contains one or more check rows. It may be from a different branch than another packet. The reporter records the full revision, packet digest, declared scope and assumptions, and the name and version of the verifier. It also checks the SHA-256 of every attached artifact against the bytes in the packet directory. Use fail or not checked if a verifier did not establish the claim. An artifact hash is not a signature and the reporter does not interpret arbitrary tool output as a proof.

```json
{
  "format": "mutinybim-verification/v1",
  "sourceRevision": "0123456789abcdef0123456789abcdef01234567",
  "checks": [{
    "item": 4,
    "id": "DeleteKeepsHosts",
    "method": "model-checked",
    "role": "assertion",
    "outcome": "pass",
    "scope": "Two snapshots, at most five walls and five openings per top-level scope.",
    "assumptions": ["One edit and no geometry in this model."],
    "tool": { "name": "Alloy / SAT4J", "version": "6.2.0" },
    "artifacts": [{
      "path": "relationships/DeleteKeepsHosts/receipt.json",
      "sha256": "<the 64 lowercase hex characters of the digest>"
    }]
  }]
}
```

This example is illustrative, not evidence. Artifact paths are relative to the packet, with no parent traversal. Check IDs must be unique within an item across packets. A report that omits a registered assertion, provides a different kind of evidence, or omits a matching positive witness leaves that item **not checked**. A failed check is never hidden by a pass. Proof, bounded model checking, tests of the implementation, and validation of one fixture stay separate. `--require-all` checks that all registered assertions for the eleven items have appropriately labeled evidence and their listed positive witnesses. It does not check that every possible claim for any item has been verified.

The reporter returns 1 for a reported failure, 2 for missing evidence when `--require-all` is used, and 3 for unusable input. It never gives a percentage or a formal-verification seal.

## Signed evidence and reviewer receipts (#105 and #110)

```text
node tools/formal-verification/attest.mjs sign evidence.json /private/location/ed25519-private.pem evidence.attestation.json
node tools/formal-verification/attest.mjs verify evidence.json /trusted/location/ed25519-public.pem evidence.attestation.json
node tools/formal-verification/report.mjs --markdown=review.md --at-revision=FULL_GIT_SHA evidence.json
```

The detached signature covers the exact packet bytes, including the recorded revision, tool versions, input hashes if present and output digests. Both signing and verification recheck the packet's output files. Verification needs a trusted public key supplied separately from the evidence. Keep private keys outside the repository. This authenticates the packet as signed by that key, not how it was produced, who owns the key, whether it covers all inputs, or whether the claim is true. Run the evidence reporter separately to evaluate registered claim coverage.

The Markdown receipt is for the original registered pilot claims. It distinguishes proofs, finite model checking, implementation tests, failures, not checked and stale evidence. The optional target marks evidence from any other revision stale for this view. This is intentionally conservative and does not infer that a code change invalidated a check. Artifact links are relative to the receipt directory. Move the receipt with its evidence tree if you want to share it. The CLI will not overwrite a receipt or a signature file.

## Reproducible, opt-in runs (#106 and #107)

```text
node tools/formal-verification/run-tier.mjs --tier quick --out /path/to/quick-run
node tools/formal-verification/run-tier.mjs --tier review --out /path/to/review-run
node tools/formal-verification/run-tier.mjs --tier deep --alloy-jar /path/to/alloy-6.2.0.jar --out /path/to/deep-run
node tools/formal-verification/run-tier.mjs --replay /path/to/review-run/run.json --out /path/to/replayed-run
```

- **Quick** runs the Node packet, attestation and runner tests without extra dependencies.
- **Review** also creates an evidence packet and reads it back through the report tool. This is the command to run for an optional review check and attach its complete output directory.
- **Deep** adds the pinned Alloy/SAT4J checks. Supply the matching Alloy release jar for both a new local run and a replay. The local runner does not download tools or change required checks.

Use a clean tracked checkout. `run.json` pins the Git revision and tree, exact bytes of every tracked formal-tool input, Node/V8/platform, and for deep runs the Alloy jar digest and Java version. It records each executed job with its log digest. Replay checks those pins and the old job logs before running the same fixed tier again in a new directory. It compares test counts, job outcomes and reported claim statuses, not elapsed times or byte-identical solver witness ordering. It never uses a command from a receipt. A failed or unavailable job stops the run and cannot be reported as a successful tier.

### Optional GitHub Actions runs

- **Run once.** From Actions, select **Formal verification (opt-in)**, select a ref and tier, and run it. The default is Review. This workflow must exist on the repository's default branch before it can be dispatched there.
- **Review a pull request.** Apply the `formal-verification` label to run Review on the PR's test merge. Updates to a labeled PR refresh the review. Unlabeled PRs do not get a verification runner. Normal fork and Actions approvals still apply.
- **Schedule Deep.** An administrator can set the repository Actions variable `FORMAL_VERIFICATION_DEEP_SCHEDULE` to `true` to run Deep on Mondays at 04:37 UTC on the default branch. Unset the variable to stop allocating scheduled runners. This change does not set that variable or require any new status check.

The opt-in job uploads the same `run.json` and supporting evidence used locally. Its receipt pins the actual checkout, including the test-merge revision on PRs. Replaying a receipt requires that Git tree and its recorded runtime, not merely a branch name. Use the `run.json` outcome rather than the presence of an upload as the pass indicator.
