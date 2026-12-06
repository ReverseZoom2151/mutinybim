# Reopen a quantity-only handoff

Use this local command to prepare exact native quantities for an estimator from a saved schedule, without exporting the authored drawing or arbitrary schedule cells. The existing `export quantities` command still produces the complete selected sheet and the as-printed schedule. Choose `quantity-handoff` when the recipient needs only native quantities.

```sh
mutiny quantity-handoff prepare saved.model.json --sheet Q-101 --schedule wall-quantities --revision 7 --out estimator.zip --json
```

The ZIP contains a generic quantity PDF, a static numeric XLSX, a JSON report, and a receipt. The PDF and workbook use the same allowlisted native measure labels, units and exact numeric values. The workbook and report retain opaque references for native contributions. The package excludes the authoring sheet, authored names and headings, cost/vendor fields, unrelated takeoff lines, and reference measurements. It is not a drawing issue, visibility grant, or anonymization of the building. Only release it through your normal recipient and approval process.

Keep the returned `digest` separately. The current prepared archive and its receipts use SHA-512. To replay it, supply the original saved model file, the same sheet/schedule and revision, the exact recorded ZIP and the retained digest.

```sh
mutiny quantity-handoff verify saved.model.json --sheet Q-101 --schedule wall-quantities --revision 7 --package estimator.zip --digest sha512:<retained-hex> --json
```

The verifier checks the retained digest and reproduces all four pieces from the saved model without opening or extracting the submitted ZIP. A substituted package, a revised source, or a stale scope does not pass. A different renderer version can make byte reproduction fail, even if quantities agree. Reopen using the original version in that case. Verification writes no file and does not approve circulation.

One package is limited to 32 projected lines and 5,000 contributors. Use a smaller native schedule for a larger job. The source must be an unlinked native class-list takeoff placed once on the selected sheet, with a totalled supported quantity field.
