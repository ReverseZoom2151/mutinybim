# Mutiny command-line model files

Run `node packages/bim-cli/bin/mutiny.mjs help` from the repository to see
the commands.

## Export a quantity handoff from a saved revision

```sh
node packages/bim-cli/bin/mutiny.mjs export quantities saved.model.json --sheet Q-101 --schedule lower-wall-quantities --revision 1 --out handoff.zip
```

Name the saved sheet and a native class-list takeoff view placed on it. The
command requires the revision you expect. Use `--snapshot-sha256` when you
also have the canonical saved model digest. It refuses to overwrite an existing
package or to print a takeoff that extends past the drawing area.

- `quantities.xlsx` has the schedule as printed, numeric native quantities
  with their units and measured basis, and the contributing element IDs.
- `drawing.pdf` is the complete selected sheet. Scoping the takeoff doesn't
  remove geometry, notes, or other views from that sheet.
- `report.json` records the same rows, the actual contributors, exclusions
  and the snapshot identity. `receipt.json` records the exact size and
  SHA-256 of each artifact.

This is a local estimating handoff, not an issued drawing. Procurement-only
items and PDF measurements are not model quantities. The scope is the selected
schedule's native items and visible quantity columns, not all quantities on the
sheet. Schedules that include linked model rows and sheets requiring
host-supplied image bytes aren't supported by this command.

To try it with synthetic data:

```sh
node packages/bim-cli/bin/mutiny.mjs new test.model.json
node packages/bim-cli/bin/mutiny.mjs run packages/bim-cli/__tests__/fixtures/quantity-package.ts --model test.model.json --apply
node packages/bim-cli/bin/mutiny.mjs export quantities test.model.json --sheet Q-101 --schedule lower-wall-quantities --revision 1 --out test-handoff.zip
python packages/bim-cli/__tests__/fixtures/verify-quantity-package.py test-handoff.zip 5.432
```

The last step is an optional independent verification with OpenPyXL and
PyMuPDF. It reads the workbook and the PDF back and checks them against the
fixture's known dimensions and the recorded hashes.

## Verify one retained clarification round

```sh
node packages/bim-cli/bin/mutiny.mjs clarification-evidence review.json filing=filing.pdf query=query.pdf response=response.pdf revised=revised.pdf --plan-digest "sha256:<reviewed-plan-hash>" --model saved.model.json --rules audience-rules.json --json
```

The operator supplies exact local files. The command does not find assets, infer
a page from filenames, issue a document, or give anyone access. The plan pin
comes from outside the plan. Review the plan before retaining its hash.

Use a JSON plan with `schema: "retained-clarification-plan/v1"`, `round`,
`questionId`, `decisionIds`, `modelDigest` (SHA-256 of exact saved JSON),
`audience` (the same label used by the existing audience preflight),
`reviewedPreflightDigest` and `stages`. Select one record and one saved
direct whole-PDF-page anchor for each stage: `filing`, `query`, `response`
and `revised_drawing`. An example of a stage entry is:

```json
{
  "stage": "revised_drawing",
  "recordId": "drawing-decision-7",
  "anchor": {
    "assetRef": "revised",
    "digest": "sha256:<exact-PDF-hash>",
    "reading": "direct",
    "locator": { "kind": "pdf_page", "page": 2 }
  }
}
```

The earlier audience receipt must use the same PDF IDs, sorted by ID, and the
same review rules. The command reopens every exact PDF, checks the reviewed
audience and supported file surfaces, and checks each saved 1-based page in the
PDF page tree. An ID is not a path or a permission grant. Scan-only pages, OCR,
regions, spreadsheets, and other kinds of evidence are not supported here.

The result identifies both sides of any recorded disagreement. It does not
choose a winner, copy claims' text or private notes, verify signatures, interpret
an RFI addressee as authorization, or deliver anything.
