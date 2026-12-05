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
