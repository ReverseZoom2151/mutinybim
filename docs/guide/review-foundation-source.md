# Reopen a foundation and anchor source review

Use this local check to compare a retained, structured foundation source with selected pad records and the saved site's named coordinate basis. It reports reference standings only. It does not interpret PDFs, estimate ground or loads, size footings or anchors, validate a structural design, or grant access to sources.

The operator supplies the saved model, a selection JSON and the exact structured source JSON. Before review, retain the source's exact SHA-256, SHA-384 or SHA-512 digest separately. Use the same values the supplier supplied and preserve the original source row IDs. Use `sourceDigest` with the algorithm prefix and lowercase complete hex.

```json
{
  "schema": "foundation-source-selection/v1",
  "modelId": "synthetic-foundation",
  "padIds": ["pad-A"],
  "sourceDigest": "sha512:<128 lowercase hex digits>",
  "crsCode": "EPSG:2283",
  "verticalDatum": "SYNTHETIC-DATUM",
  "reactionAxes": "model_xyz",
  "loadCases": ["Gravity"],
  "lines": [{ "id": "anchor-line", "from": "A1", "to": "A2" }]
}
```

The source contains three named arrays. Each dimensional value has a `value` and supported `unit`. Anchors use `model_xyz`, with the offset measured from the named native level, not from the top of the pad. Ground rows use the named vertical datum. Reactions are keyed by pad, optional anchor and load case. Supply explicit zero if it is in the source. Missing components are not assumed to be zero. Reactions retain their declared axes. They are never rotated or combined by this command.

```json
{
  "schema": "foundation-source-rows/v1",
  "anchors": [{ "id": "A1", "padId": "pad-A", "levelId": "ground", "row": "A.1", "axes": "model_xyz", "x": { "value": 2, "unit": "m" }, "y": { "value": 3, "unit": "m" }, "levelOffset": { "value": -200, "unit": "mm" } }],
  "ground": [{ "padId": "pad-A", "row": "G.1", "verticalDatum": "SYNTHETIC-DATUM", "elevation": { "value": 10.3, "unit": "m" } }],
  "reactions": [{ "padId": "pad-A", "anchorId": "A1", "row": "R.1", "loadCase": "Gravity", "axes": "model_xyz", "values": { "fz": { "value": -12, "unit": "kN" } } }]
}
```

This example intentionally leaves the second anchor and five reaction components unresolved. A separate complete row is not inferred. The report gives native model and native shared positions in millimetres, not a new survey projection or force transform.

```sh
mutiny foundation-source-review saved.model.json --selection selection.json --source rows.json --json
```

Retain the `basisDigest` with the reviewed selection. Add `--receipt <digest>` to compare the same source, selected records, levels and site after reopening. Changed source bytes are refused, and a changed native basis or unresolved input gives a nonzero exit. The command only reads the three explicit files and writes no model, PDF, or source artifacts.
