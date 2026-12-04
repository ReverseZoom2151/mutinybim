# PDF takeoff evidence fixtures

Run the opt-in implementation checks with the repo's dependencies installed.

```sh
node --import tsx --test tools/formal-verification/pdf-takeoff/quantity.test.mts
```

These tests need the PDF quantity handoff from upstream #361 and the compound-area and carry-forward work from fork #37, #42 and #45. They are separate from the drawing and schedule fixtures that run against main directly.

- **FVR #91, area reconciliation.** An independent integral-cell counter measures a synthetic L-shaped region and a detached rectangle, with three deductions. The native commit and frozen handoff must report the same gross, excluded and net areas at two calibrations. Separate controls have exactly six cells of double coverage in two deductions or two regions. The native command must refuse each without saving a partial row.
- **FVR #92, exact evaluated revision.** Two synthetic two-page PDFs have their real bytes hashed. A compound measurement moves from the reviewed earlier page 1 to the intended later page 2 with nontrivial rotation. The native commit must preserve the original measurement and record the precise evaluated model revision, both source pages and the recalculated area in the frozen handoff. A different page of the exact same PDF, a third PDF digest, contact with a reviewed contour and a model edit after preview each cause a refusal.

The tests cover selected axis-aligned fixtures and command/receipt behavior, not arbitrary geometry, cross-page physical deduplication, or a hosted file-provider claim. They do not change production behavior or run in the default Jest suite.
