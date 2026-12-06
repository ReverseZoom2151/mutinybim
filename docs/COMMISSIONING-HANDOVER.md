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
