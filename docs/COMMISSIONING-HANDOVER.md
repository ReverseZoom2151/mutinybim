# Review commissioning and handover evidence

Start from the exact saved model revision. Name a service link or select the known run anchors for a routed system. List the components, tests, and operating or maintenance manuals required for each discipline. The report shows any native members in the selected network that were not listed, and it keeps unread anchors and model records visible.

- **Installation record.** Declare the exact signed or recorded inspection file digest, installed tag, recorder, and date against the native component. A manufacturer's warranty is supplementary and does not show that the named component was installed. Use `digest` with SHA-256, SHA-384 or SHA-512. Legacy bare `sha256` is accepted instead.
- **Test record.** Pin the original result, method, date, and exact installation receipts for all tested components. A failed or inconclusive result stays visible. A test does not transfer to a replacement installation.
- **Operating or maintenance manual.** Pin the original document and identify the installed item it covers. A warranty does not fill a required manual slot.

Run the `commissioning-handover` example once to create a synthetic native system and save it. Run the recipe again on the saved model to read its coverage report. The report deliberately shows one recorded installation and test result, a warranty that does not count as installation, and a missing manual. Use `checks.commissioningHandover` in an existing model to review your own declared scope. It reads the saved input slice before preview edits and identifies a partial slice rather than silently treating it as the whole model.

The report pins supplied provenance and distinguishes the stated outcomes. It does not authenticate signatures, perform the tests, certify a physically installed system, publish a package, or authorize acceptance.

To keep retained evidence across a saved revision, copy the exact
`componentPin` into its installation declaration and retain the original
installation receipt and source revision. Tests carry forward only with
`installationPins` for all their installations, and manuals only with their
one `installationPin`. These pins refer to each installation's
`currentInstallationPin`. Changed scope, part definitions, placement, hosts,
or other native inputs in the pinned records require review. Linked hosts or
unread dependencies do not get a fresh native pin. Declarations without such
pins remain revision-specific. None of these fingerprints checks external file
bytes or the identity of a reviewer.

## Host-only exact file and approval review

The host can call `prepareCommissioningApproval` against its resolved saved
model and artifact store. Resolve each named asset and original version only
within that model's authorized scope. Do not treat an asset key as a filename
or URL. Missing and inaccessible sources are both unavailable. The preparation
reopens and hashes the original file bytes, checks all current native members
and declared requirements, and exposes a signing basis only where the current
installation pins, passing test records, manuals and source bytes agree. A
missing requirement or an unlisted native member withholds the basis.

`commissioningApprovalBinding` uses that basis to prepare the canonical
bytes a reviewer would sign. The binding includes the model, system, exact
installation, test and manual records, declared scope and validity dates. A
normal saved revision that leaves this basis unchanged does not force another
signing, but an updated source or system basis must be reviewed again.

`reviewCommissioningApproval` rebuilds and reopens that basis before checking
the draft envelope. Supply the trusted host date and an independent authority
adapter that verifies the person's ML-DSA-65 or ML-DSA-87 signature and their
current project and system standing. The kernel checks the exact payload digest
separately. A missing, unsupported or revoked provider remains unverified. No
provider or key is installed by this feature. The provider cannot be supplied
through the script kit.

A verified result says only that the scoped reviewer attested to the evidence.
It does not certify physical installation, independently interpret the source
files, sign each source file, accept a system, or issue or send a deliverable.
