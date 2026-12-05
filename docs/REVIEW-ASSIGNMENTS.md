# Track who is reviewing a specific file

Use the declared deliverable matrix to follow one scoped review over revisions. A review assignment names a responsible organization, a role, and one person by their stable account identifier. A chat mention is not an assignment and does not delegate authority.

- Keep the assignment id while the assigned person's scope and role stay the same. A change to the person or role changes the assignment digest and leaves the earlier receipts visible but no longer current.
- Record when the exact file arrived. Match the deliverable's file name or source id, revision, and measured SHA-256 digest. The document may exist in the matrix without being received for this review.
- Record the response and decision date against that receipt. The report distinguishes changes requested, declined, or a recorded acceptance. Conflicting responses on the same recorded day are left unresolved.
- If a different person responded, a trusted host can verify the exact delegation. This checks the identity, role, organization, assignment, artifact and decision date against authority held by the host. A script can report a delegation reference but cannot verify it or make itself a delegate.

Changing or superseding a file keeps the reviewer and clears the old response from the current standing. The prior receipt and response remain visible as historical evidence. This view does not send files, apply decisions, authorize issue, authenticate a response signature, or grant access.

Run `npm run example -- review-assignments` for a synthetic revised-layout example. The report is read-only. The sample also makes a native review sheet so the result can be checked in the ordinary preview and approval flow.
