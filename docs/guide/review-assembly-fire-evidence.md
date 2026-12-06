# Reopen documented wall and opening fire evidence

This local review compares explicit native wall or opening records with a separately retained requirement, tested listing and documented installation. It is an evidence comparison only. It does not interpret regulations, certify a fire rating, authenticate the source issuer, or establish that a wall was built as documented.

Use the reviewed file digests with an algorithm prefix and full lowercase hex. The command accepts SHA-256, SHA-384 and SHA-512. The selection binds the three source files and maps each reviewed row to its native wall, and to its hosted opening where applicable.

```json
{
  "schema": "assembly-evidence-selection/v1",
  "modelId": "synthetic-fit",
  "requirementsDigest": "sha256:<exact requirements hex>",
  "listingsDigest": "sha384:<exact tested listing hex>",
  "installationDigest": "sha512:<exact documented installation hex>",
  "rows": [{ "id": "A1", "role": "opening", "wallId": "wall", "openingId": "opening", "requirementId": "R01", "listingId": "L01" }]
}
```

- `assembly-requirements/v1` holds `rows` with `id` and `performance`. Resistance uses `{ "kind": "resistance", "criteria": "test-criteria", "minutes": 60 }`. Reaction to fire instead has `kind: "reaction_to_fire"`, `system` and `classification`. The command does not translate between measures or assume equivalence between different criteria.
- `assembly-tested-listings/v1` holds `rows` with `id`, `role`, `coverage`, `performance`, `wallType`, `wallThicknessMm`, `wallLayers` and `requiredDetails`. `wallLayers` is the tested order of `{ materialId, thicknessMm, function? }` objects. For `role: "opening"` the listing also needs `opening` with `typeId`, `openingType`, `minWidthMm`, `maxWidthMm`, `minHeightMm` and `maxHeightMm`. Enter only limits explicitly covered by the listing. Product-only evidence never establishes assembly applicability.
- `assembly-documented-installation/v1` holds `layerSets` with `id` and ordered `layers` in the same format as the tested layers. The command resolves the wall's native `material.layer_set` reference against that catalogue. `rows` uses the selection ID plus `wallId`, optional `openingId`, and a `details` map to document the specified installation. Listing details such as wrap or joint systems must be explicitly present with matching values. Names are exact IDs, not inferred equivalences.

```sh
mutiny assembly-evidence-review saved.model.json --selection selection.json --requirements requirements.json --listings tested.json --installation installed.json --json
```

A match means the supplied documents agree with the supported native and documented details and are ready for a reviewer. Even an unchanged nominal rating does not excuse a different ordered layer stack, host, or opening type and size. Missing or unsupported evidence is unverified. Keep the final `basisDigest` independently, then pass it with `--receipt` on replay. A change to a selected record, its type, or a pinned source needs a new review. The command writes nothing and does not change model access.
