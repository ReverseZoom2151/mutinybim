# Contract milestone evidence

The script kit can review a narrowly scoped list of contract milestones for
advance, delivery, commissioning or acceptance. It lists each stated share
in basis points of the same contract scope. It does not interpret terms,
calculate what to pay, make a milestone complete, or create an invoice.

1. Retain the contract excerpt and each milestone's cited decision with its
   source revision and digest. Pin the structured plan separately.
2. Record submitted documents and cited acceptance or rejection decisions by
   required document slot. Pin that register to the exact plan revision.
3. Give `cost.reviewPaymentTriggers` observations of the retained document
   revisions. Compute these digests from the actual bytes at intake. The kit
   compares the supplied digests and keeps the observed ones in the receipt.
   It does not fetch files, verify signatures or establish anyone's authority.
4. Optionally supply the exact procurement ledger receipt. An event in that
   ledger is planning context even after its date has passed.

A matching cited acceptance is recorded as `accepted_evidence_recorded`.
Unobserved or changed evidence, an unverified approval, and a cited rejection
are separate outcomes. No outcome determines legal or financial approval.
Explicit invoice or payment processing belongs to a separate authorized
workflow.

The synthetic `payment-trigger-evidence` example runs through the ordinary
script tools and does not change the open model.

## Exact dated readiness for a trusted host

The script API deliberately reviews citations only. An agent cannot supply its own approval verifier. A host that already has an approved ML-DSA-65 or ML-DSA-87 provider and independent review authority can call reviewContractMilestoneReadiness with a date and a recent authority check.

The proof covers the exact contract, milestone, plan/evidence digests, observed citation receipt and its validity window. First re-open the exact cited records. Then check their dates and the proof's validity, its binding to the canonical bytes, and the trusted provider's current assessment of both the signature and the signer's authority for this exact milestone. A valid mathematical signature from the wrong person is insufficient. A changed receipt, missing documents, revoked signer, unsupported algorithm, missing provider, or expired or future evidence cannot advance the row.

No readiness status here creates an invoice, marks completion, determines an amount payable or dispatches anything. One local test verifies an ephemeral synthetic ML-DSA signature through Node Web Crypto on a runtime that supports the algorithm. The current supported Node 22 configuration does not get a signing capability or a classical fallback from this change.
