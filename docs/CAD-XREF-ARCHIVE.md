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
