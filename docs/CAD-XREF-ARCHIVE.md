# Reopen CAD Xrefs from a saved drawing archive

Use this review when you have a saved model snapshot, its pinned DWG or DXF
underlay, and exact copies of the drawing files it refers to. Run it separately
for each saved revision you need to examine. It does not choose which revision
was issued, copy a file, change a model, or merge the referenced geometry.

```text
mutiny review drawing-xrefs retained.model.json --manifest pins.json --manifest-digest sha384:<digest-of-pins-json> --copies copies.json --json
```

The manifest is UTF-8 JSON with these fields.

| Field | Value |
| --- | --- |
| `format` | `mutiny-native-drawing-xref-manifest/v1` |
| `snapshotDigest` | Digest of the exact saved model file bytes |
| `underlayId` | ID of the saved CAD underlay carrying an original-file receipt |
| `rootSlot` | Bundle-relative name of that original drawing, for example `plan.dxf` |
| `slots` | Array of `{ "slot": "refs/levels.dwg", "bytes": 12345, "digest": "sha384:<hex>" }` entries for the root and its drawing dependencies |

Use the manifest digest from your existing archive receipt. A digest you just
computed from an untrusted manifest proves only that you reopened the same
bytes you supplied, not what the issuing team approved. SHA-256, SHA-384
and SHA-512 pins are accepted. Use SHA-384 or SHA-512 for new archival pins.

The copies file is UTF-8 JSON with a `copies` array. Each entry supplies the
bytes directly as `{ "slot": "refs/levels.dwg", "provenance": "retained", "base64": "<bytes>" }`.
Use `alternate` when you selected a replacement copy. The provenance label is
a declaration, and the review checks the actual bytes either way.

## Share bytes across drawing sets

Add `--blobs shared.json` to reuse the same drawing bytes across multiple
revisions or sets. The shared file holds a `blobs` array. Each entry has a
`digest` and canonical `base64`. In each copies file, replace the `base64`
field for a shared drawing with `blobDigest` naming that exact digest.

For example, one set can map `east/frame.dwg` to a shared DWG and another
can map `west/structure.dwg` to it. A reference to `details/grid.dxf` inside
the DWG then needs `east/details/grid.dxf` and `west/details/grid.dxf` in
the respective sets. Both aliases retain their own provenance and manifest
pins. A missing alias or missing blob is reported as `copy_missing` at
the exact slot, even if another slot has the same bytes. Compare the
SHA-384 `contentDigest` of reopened slots to identify duplicate bytes
across sets that used different pin algorithms.

Each review checks up to 64 shared blobs. The combined decoded size of
shared and inline bytes is limited to 32 MiB. The limit on the pinned
drawing set below counts each logical slot separately.

## Read the result

Drawing names resolve relative to the declaring file and match pinned bundle
names exactly. The reviewer never opens a path written inside a drawing.
An unsupported, absent, changed, unreadable, cyclic, or unused pin makes the
receipt incomplete and exits with status 1. Complete means every external
DWG or DXF declaration exposed by the native reader matched a supplied drawing
in this manifest. It is not a claim about linked PDFs, image underlays, hidden
application dependencies, drawings not in the archive, or geometric alignment.

The review accepts at most 64 drawings, 8 MiB each and 32 MiB in total, and
at most 128 external drawing declarations per drawing. Use the existing
`mutiny review drawings` to separately reopen paired original DXFs and pinned
PDF pages for retained and current revisions.

## Review a named raster and a separate print

`drawing-dependencies` starts with the same Xref review. For drawings it
successfully reopens, it also inspects the raster image entities and their
definitions, the text and big-font filenames in text styles, and plot-style
filenames in layouts that the native reader exposes. It does not evaluate
styles or render raster images.

```text
mutiny review drawing-dependencies retained.model.json --manifest pins.json --manifest-digest sha384:<digest-of-pins-json> --copies copies.json --assets assets.json --assets-digest sha384:<digest-of-assets-json> --asset-copies asset-copies.json --json
```

Supply a separately pinned `assets.json` with these fields.

| Field | Value |
| --- | --- |
| `format` | `mutiny-native-drawing-asset-manifest/v1` |
| `drawingManifestDigest` | The exact digest supplied in `--manifest-digest` |
| `slots` | `{ "slot": "images/site.png", "bytes": 12345, "digest": "sha384:<hex>" }` entries for the original PNG bytes and any selected PDF |
| `fallbackPdf` | `null`, or `{ "slot": "prints/sheet.pdf", "underlayId": "saved-pdf-id" }` identifying a separate PDF underlay saved in this snapshot |

The asset copies use the same explicit `{slot, provenance, base64}` format as
the drawings. The review matches PNG names against safe, exact bundle-relative
slots, checks the byte length and digest and recognizes the PNG header. It
does not decode the image or trust a CAD flag that says the image is loaded.
Missing, changed, unsupported or unpinned raster references give an incomplete
raster result. Font and plot-style rows pair `declared_not_loaded` with
`supply: "not_supplied_to_review"`. The review accepts only PNG and PDF
asset copies. A named font may exist on the author’s system. The report
only says that the review received no font bytes and did not load it.
The raster result and the independent PDF make no claim about text fidelity.
Use `--blobs` for shared drawing bytes as in the Xref review above.
These are not checks of hidden dependencies, standalone plot settings, content
completeness, format integrity beyond the PNG header or how the CAD will plot.

If selected, the PDF must match the saved underlay's original bytes and page
number as well as the asset pin. The exact page must have vector segments
the existing PDF reader can extract. Text alone is not enough. The PDF result is independent
of CAD, so a valid print never turns a missing raster into a successful CAD
check. The command exits with status 1 for an incomplete Xref/raster review
or an unavailable requested PDF. Asset files have the same limits as drawing
files. More than 128 distinct native asset declarations in one drawing make
the raster result incomplete. Nothing opens a declared path or changes the
saved snapshot.
