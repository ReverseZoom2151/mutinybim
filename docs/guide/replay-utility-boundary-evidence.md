# Reopen a utility boundary evidence review

This local check compares named electrical endpoints and an existing feeder with exact retained documentary records. It does not authenticate an issuer, approve a supply or connection, verify a signature, decide a service rating, or compute a fee. The cited application status is kept separate from whether it matches the selected native scope.

The operator supplies the saved model and three explicit JSON files. Retain the SHA-256, SHA-384 or SHA-512 digests for the boundary and records before preparing the selection. The example uses synthetic reference IDs.

```json
{
  "schema": "utility-boundary-selection/v1",
  "modelId": "synthetic-service-boundary",
  "boundaryDigest": "sha384:<exact boundary hex>",
  "recordsDigest": "sha512:<exact connection records hex>",
  "requiredReferences": ["route-plan"]
}
```

The boundary file uses `utility-boundary-evidence/v1` with `boundaryId`, `revision`, `locationBasis` (`proposed` or `survey_reference`), `toleranceMm`, `utility`, `customer`, `feederId` and `feederSourcePort`. Both endpoints name `partId`, `connectorId`, `levelId` and `pointMm` as `{ x, y, z }` in model millimetres. The vertical coordinate is an absolute model elevation, not a local connector offset. The utility-side physical point can be different from the named source port of the feeder.

The documentary record file uses `utility-connection-records/v1` with a `references` array of `{ id, digest }` and these independent optional records:

- `design` gives `id`, `boundaryDigest`, and typed `capacity`, `voltage`, `frequency` as `{ value, unit }` pairs. Apparent capacity uses `VA` or `kVA`. Real power cannot substitute for apparent capacity. The reported voltage must agree with the saved receiving connector for this check.
- `estimate` and `issuedCharge` each give their own `id`, named `issuer`, `boundaryDigest`, `currency` and integer `minor`. These are read as documented amounts. They are never derived from capacity, converted, or compared as cheaper or costlier.
- `authority` gives `id`, `issuer`, cited `status` (`submitted`, `returned`, or `accepted_in_record`), the `boundaryDigest`, `designId`, `designDigest`, and `dependencies` as `{ id, digest }` pairs. The `designDigest` is the canonical JSON hash of the exact `design` row. Dependency IDs and digest declarations must match the selected records. This does not open the underlying dependency files or verify the source issuer.

```sh
mutiny utility-boundary-replay saved.model.json --selection selection.json --boundary boundary.json --records records.json --json
```

Store the `basisDigest` with the reviewed selection and use `--receipt` on replay. A moved endpoint, different feeder, revised boundary, changed design with the same ID, or missing dependency cannot keep the earlier documentary standing. A submitted or returned record is not an acceptance even if it matches the native scope. Nothing is written and no external action is taken.
