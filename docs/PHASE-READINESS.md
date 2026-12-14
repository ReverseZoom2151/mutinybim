# Review what can start next

Use the declared deliverable matrix to review whether a phase has everything it needs. Each phase lists its own scoped files, prerequisite phases, and any people or organizations that must confirm a shared basis or receive its exact inputs. The report leaves independent work ready even while a downstream phase is blocked.

1. Select the current project revision and the applicable deliverable template. Enter distinct file receipts and reviews for each discipline. A missing, unreviewed, unsigned, or unaccepted waived row stays a blocker.
2. Read the candidate basis digest once the required files and prerequisite handoffs are current. Record the references from each declared organization and role against that digest. One party's record does not clear another party's requirement.
3. Use the actual receipt from each named downstream recipient. It must identify the same basis digest, source phase and destination phase. A general meeting note or a planned send does not count as receipt.
4. When a source file is revised, record the new basis and collect the applicable decisions and receipts again. Their old evidence remains distinct and does not clear the new blocker.

The recipe `npm run example -- phase-readiness` produces a synthetic example with a shared layout and support basis, an independent site check, a process designer who received the exact inputs, and a consultant who has not. The `documents.phaseReadiness` report itself is read-only. The sample script additionally makes a review sheet with a summary.

The digest covers the declared phase, model revision, matrix template, current artifact pins and dispositions, prerequisite basis pins, and required parties. Ready means the reported records satisfy this plan. It does not authenticate a signature, confer model access, deliver a file, or authorize construction or issue.

A required input can name the organization and role responsible for its blocker. A temporary waiver pins the decision, exact artifact (or explicit absence), and UTC expiry. A supplied evaluation instant keeps the result reproducible. Expiry or a replaced source blocks just the dependent phases until reviewed. These records do not authenticate a signature, confer model access, or issue any file.

## Check a phase before preparing review PDFs

Run documents.phaseReadiness against the saved revision you will prepare.
Keep the template, plan, deliveries and readiness inputs as JSON. Add the
selected ready row's phaseId (its id) and basisDigest to that object. Save it
as review.json. Use the existing two-variant selection file and snapshot pin.

    mutiny variants prepare source.model.json --spec variants.json --snapshot <digest> --out new-folder --phase-review review.json --phase-input layout-copy layout.pdf --phase-input support-copy support.pdf

Supply a separate --phase-input receipt-reference path for each current
receipt in the selected phase and its transitive prerequisites. The CLI
reads the files named on the command line. It checks the actual bytes
against their declared digests. A missing input, changed basis, outstanding
handoff or expired waiver stops preparation before any output is written.
The CLI checks expiry against the machine clock even if the script reported
an earlier time. Unrelated blocked phases can stay blocked. Check the
reported phase and basis alongside the snapshot and receipt digests.

This is an optional local check for a selected plan. Selecting the phase
does not bind a particular sheet to that phase. Reviewers still select
and inspect both variants. A JSON flag cannot establish a trusted approval.
Rows requiring signatures remain blocked without a verified approval.
The CLI leaves phase details out of both audience PDFs and receipts.
Preparing a preview does not authorize distribution or issue.
