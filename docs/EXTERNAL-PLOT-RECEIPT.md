# Check an external author PDF plot

The drawing-set print and issue commands keep receipts for files rendered from a native MutinyBIM model. The local `plot-receipt` command checks an external author's original PDF instead. It never renders a MutinyBIM sheet, changes an issue, or certifies that a drawing is correct.

Prepare a review file for one 1-based page. Supply paper width and height in the expected displayed orientation, with a dimensional tolerance. Pick a title-block rectangle using fractions from the visible page's top left. Specify the exact phrases used for the number, title and revision. Give the plot's intended scale and a known model distance between two unique printable control labels. The labels' PDF text baseline origins must be the agreed control positions. Do not select one printed scale caption as both anchors.

```json
{
  "page": 1,
  "sheetNumber": "A-124",
  "paper": { "widthMm": 841, "heightMm": 594 },
  "paperToleranceMm": 1,
  "titleBlock": {
    "region": { "left": 0.6, "top": 0.7, "right": 1, "bottom": 1 },
    "numberText": "A-124",
    "titleText": "SYNTHETIC LEVEL PLAN",
    "revisionText": "REV R2"
  },
  "scale": {
    "denominator": 100,
    "modelDistanceMm": 10000,
    "firstLabel": "PLOT CONTROL A",
    "secondLabel": "PLOT CONTROL B",
    "toleranceMm": 0.5
  }
}
```

```sh
mutiny plot-receipt author.pdf --expect review.json --out author-plot-receipt.json
```

The receipt pins the SHA-256 of the entire, unchanged input PDF and identifies the particular page. It reports both physical media size and visible crop size, exact title-block phrase observations, and the calculated and measured control distance. For a known 10 m at 1:100 the expected interval on paper is 100 mm. If the measured interval is 90 mm, it returns `needs_review` and exits with code 1 even if the PDF opens, its printed label says 1:100 and the paper remains A1. A smaller or cropped page also needs review. The optional JSON receipt is kept even when the page needs review.

For two-dimensional scale evidence, add `crossScale` to the page expectation. It has `modelDistanceMm`, `firstLabel`, `secondLabel` and `toleranceMm`, and uses the primary scale's denominator. Choose an interval perpendicular to the primary one. The two measured directions must be within five degrees of perpendicular. Both intervals must match independently, so a correct interval along one axis cannot hide a stretched or compressed interval along the other.

For a complete author plot set, `--expect` also accepts an object with `schema` set to `external-plot-batch/v1`, `sourceSha256` set to the retained complete PDF digest (including `sha256:`), and `pages` set to the page expectations above. List each page and expected sheet number once. A batch checks up to 64 pages from one retained source, reports each page separately and names pages omitted from the manifest. A failed or unlisted page prevents a clean batch receipt. A different PDF digest refuses the review before a receipt is written. The command still does not issue, publish or certify the drawings.

You can optionally add `pdfDeclarations` to any page expectation. This makes specific original PDF resource declarations required on that page, independently of paper, crop, title and scale.

```json
{
  "pdfDeclarations": {
    "fontNames": ["Helvetica"],
    "optionalContentGroups": ["Coordination notes"]
  }
}
```

Use the exact case-sensitive names from the original PDF. Font names are `/BaseFont` entries in that page's PDF resources, including the subset prefix if written. An optional content group must be registered by the PDF and referenced by that page's `/Properties`. A same-named group elsewhere in the PDF, a similarly named group, ambiguous names, or unsupported resource structure cannot meet the requirement. The receipt returns observations only for the names requested. It will need review if a required declaration cannot be verified, even if the scale checks pass.

This checks declarations only. It does not prove that the declared font was used, embedded or reproduced correctly, or that a group was printed, visible, or represented a CAD layer. Original CAD print-layer coverage remains explicitly unsupported, including flattened plots and content nested outside the supported page-resource scope.

The review only applies to the selected intervals, title-block phrases and requested declarations. It does not infer a scale from a label, check other viewports, perform OCR, or establish that a graphic printed correctly on a physical printer. Missing or ambiguous text anchors do not count as a measurement. A plot with only raster images, CAD outlines, or nonextractable text needs manual review or new explicit control marks. The digest is a content identifier, not a signature or approval.

See G-024 in Showcase and request `bim_script_reference({ example: "external-plot-review" })`. The scripts compare supplied measurements only. The local command is what observes original PDF bytes.
