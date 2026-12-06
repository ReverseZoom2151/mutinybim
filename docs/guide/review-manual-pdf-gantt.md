# Review manual PDF schedule anchors

Keep the original PDF and write a separate JSON layout. For each band, identify
the start and the **exclusive** end on the PDF. An endpoint can be pending. Use
a distinct row ID per band, even if several bands share a label. Repeated
labels do not merge bands.

```json
{
  "format": "mutiny-pdf-gantt-layout-v1",
  "source": {
    "assetRef": "programme-01",
    "digest": "sha256:0000000000000000000000000000000000000000000000000000000000000000"
  },
  "rows": [{
    "id": "survey-first-band",
    "label": "Survey",
    "start": {
      "state": "confirmed",
      "date": "2026-03-02",
      "reviewRef": "manual-axis-review-01",
      "locator": { "kind": "pdf_page", "page": 1, "region": { "left": 0.2, "top": 0.3, "right": 0.3, "bottom": 0.35 } }
    },
    "endExclusive": {
      "state": "pending",
      "locator": { "kind": "pdf_page", "page": 1, "region": { "left": 0.5, "top": 0.3, "right": 0.6, "bottom": 0.35 } }
    }
  }]
}
```

Replace the example digest with the exact source digest (SHA-256, SHA-384 or
SHA-512, lowercase hex). The source label is an asset key, not a path or
permission. Pages are one-based. Regions are fractions of the displayed page
with the origin at top left. Once a person resolves an endpoint, set it to
`confirmed` and add the ISO date and the review reference. If the printed plan
uses inclusive ends, the reviewer must translate to an exclusive end; the
tool cannot infer the convention.

    mutiny schedule gantt programme.pdf --layout anchors.json --out pdf-review.json

The command checks the exact file and that every cited page exists. It retains
both source digests and each declared coordinate, withholds pending or
contradictory intervals, and refuses a revised PDF. The original PDF and layout
are unchanged. Keep both alongside the review. The regions identify evidence
for a person to find, not text or colors extracted or interpreted by the tool.
Review references are not signatures. No progress, model dates or approvals
are inferred. In a script, `documents.reviewPdfGantt` checks only disclosed
layout data and reports that it did not reopen the file.
