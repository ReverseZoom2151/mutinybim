# Review a saved opening against two explicitly reviewed DXFs

Use this review for a native wall opening and its exact, hand-selected ASCII
DXF model-space LINE marker. The marker must span the accepted opening's width
on its wall centreline, in the same level coordinate frame. Do not select an
entity by proximity. A DXF handle alone is not a cross-revision identity.
The person reviewing the originals must confirm that they intentionally retain
the same marker handle in this series before recording the review.

Prepare a UTF-8 manifest with these exact fields:

| Field | Value |
| --- | --- |
| `format` | `mutiny-dxf-opening-revision/v1` |
| `modelId`, `openingId`, `reviewId` | Exact saved model, native opening and acceptance IDs |
| `seriesId` | Reviewer-supplied logical document-series ID |
| `markerHandle` | The single approved uppercase hexadecimal handle, without leading zeroes |
| `retainedUnderlayId`, `currentUnderlayId` | Distinct saved DXF underlay IDs in their respective snapshots |
| `retainedDigest`, `currentDigest` | Exact original-file content digests |

Each digest is `sha256:`, `sha384:` or `sha512:` followed by the full lower-case
hex digest. Prefer SHA-384 or SHA-512 for new archival pins. The DXFs must also
match the linked underlays' existing original-file receipts. Hash the exact
manifest bytes and record that digest with the retained drawing ID as
`sourcePairDigest` in `documents.recordOpeningReview`. The usual preview and
approval save that decision. A computed digest is not a signature and does not
replace the reviewer confirming the two sources and the selected identity.
Keep the verified retained drawing available on both saved heads.

```text
mutiny review opening-revision retained.model.json current.model.json --retained-dxf A-201-R1.dxf --current-dxf A-201-R2.dxf --pair opening-pair.json --json
```

This reopens only the five explicitly selected files. A moved or changed
marker reports the native opening area and its actual host wall's net face
area and volume with their IDs and units. These are dependency witnesses,
not new quantities or a prediction of which numbers a future model edit
would change. A nearby opening, unrelated wall rows, and gross area and
length are not included. Other wall cuts changed since review make the
quantity scope unverified. Missing or duplicate handles, changed source
bytes, drawing frames, or stale decisions produce an unverified receipt
without quantity rows.

This review does not chase links, infer continuity if the handle changes,
read nested blocks, compare arbitrary DWG/PDF marks, apply model edits,
or approve a replacement opening.
