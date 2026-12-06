# Review responsibilities for a model interface

Use the local CLI to compare a reviewed responsibility split against a saved native model and source files already available to the reviewer. Reporting a candidate does not assign that party. A matching receipt is a local check, not a signature, contractual acceptance, permission grant, or instruction to release anything.

Prepare a selection with the exact native zone and interface record IDs, the nominated parties and any other native dependencies relevant to the split. For example, an equipment opening's host is automatically included. A separate slab or support not referenced by the opening goes in `relatedIds` if relevant. The command does not infer a geometric relationship or responsibility from overlap, wording, or vendor identity.

```json
{
  "schema": "interface-responsibility-selection/v1",
  "modelId": "sample-model",
  "zoneId": "technical-zone",
  "interfaceId": "reviewed-access-opening",
  "relatedIds": ["adjacent-support"],
  "parties": [{ "id": "supplier", "label": "System supplier" }, { "id": "owner", "label": "Owner team" }],
  "roles": [
    { "role": "supply", "candidates": ["supplier", "owner"], "nomination": { "partyId": "supplier", "sourceId": "boundary-note" } },
    { "role": "design", "candidates": ["supplier", "owner"] }
  ],
  "deliverables": [{ "id": "boundary-note", "label": "Equipment boundary note" }, { "id": "reactions", "label": "Structural reactions" }]
}
```

For a received file, add the exact `sourceDigest` such as `sha512:<lowercase hex>` to its deliverable and supply its path explicitly after the source ID. Omit the digest for a missing deliverable. A role without a nomination stays unresolved and can list both parties.

```sh
mutiny interface-review saved.model.json --selection selection.json boundary-note reviewed-note.pdf --json
```

Review the candidate split, named sources, and the reported record list before retaining the output `basisDigest` independently. Re-run the same review with `--receipt <digest>` to compare it. A changed party, native dependency, or declared source pin makes the old basis stale. A nominated party is reported as matching the review only when its source bytes also match. An unrelated model edit does not affect the basis. No files are written and paths or raw source content are not in the report.
