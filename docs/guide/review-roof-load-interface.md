# Reopen a roof equipment load handoff

Use this local evidence review to show selected rooftop equipment, named stations on native structural beams and independently supplied force cases. It does not choose supports, check that the equipment's whole footprint fits, determine bearing, distribute loads, or approve structural capacity. Its roof check is limited to the equipment reference point on the selected level and roof plan, excluding recognized roof voids.

Keep the exact load source digest independently. Provide the selection with the saved model ID, native roof ID and each equipment ID. Beam stations are millimetres in plan from the beam's native start toward its end. Choose the IDs yourself, including the names used in the load document. A native authored host is reported separately from other named candidate stations.

```json
{
  "schema": "roof-load-interface-selection/v1",
  "modelId": "synthetic-roof-loads",
  "roofId": "native-roof",
  "sourceDigest": "sha512:<128 lowercase hex digits>",
  "rows": [{ "partId": "unit-on-roof", "loadCases": ["operating", "maintenance", "uplift"], "supports": [{ "id": "A", "beamId": "native-beam", "stationMm": 2500 }] }]
}
```

The load source uses three directional forces in the declared model axes. The command accepts typed force units such as `N` or `kN`, keeps the sign alongside each case, and never rotates or combines cases. Absent components are not assumed to be zero. Supply one row per selected case, with exactly the selected station IDs. This example leaves operating and maintenance deliberately unresolved.

```json
{
  "schema": "roof-load-source/v1",
  "rows": [{ "id": "UL-1", "partId": "unit-on-roof", "case": "uplift", "axes": "model_xyz", "supportIds": ["A"], "fx": { "value": 0, "unit": "N" }, "fy": { "value": 0, "unit": "N" }, "fz": { "value": 700, "unit": "N" } }]
}
```

```sh
mutiny roof-load-interface saved.model.json --selection selection.json --source loads.json --json
```

Save `basisDigest` with the reviewed inputs and pass it back with `--receipt` on replay. The supplied bytes must match the source pin, and a change to the selected roof, equipment, beam, level, type, voids, or load source needs a new review. Unresolved data and a stale basis return nonzero. The command writes nothing and does not change model access.
