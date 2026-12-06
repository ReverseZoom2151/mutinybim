# Review one wall opening from retained CAD

Leave the full author drawing linked. This local review can propose one
unfilled wall opening from a straight, top-level model-space `LINE` in an
ASCII DXF already pinned by a saved CAD underlay. The endpoints have to lie
on the centreline of the explicitly selected native wall at the saved level.
They define only the span along that wall, not its height, sill, fill, fire
rating or construction requirements.

Use the same original DXF whose exact bytes the underlay pinned. Set the
stored CAD units and reviewed placement on the native level, then prepare a
selection file. Choose the exact line handle and enter the height and sill in
millimetres. Layer names don't imply an opening. State which exact layer is
eligible and which one stays linked.

```json
{
  "format": "mutiny-native-dxf-hosted-opening/v1",
  "underlayId": "architect-original",
  "wallId": "selected-native-wall",
  "levelId": "L2",
  "openingId": "one-reviewed-opening",
  "markerHandle": "2A",
  "heightMm": 1100,
  "sillMm": 300,
  "layerMap": [
    { "layer": "A-OPENING", "treatment": "opening" },
    { "layer": "A-REF-ONLY", "treatment": "linked_only" }
  ]
}
```

```text
mutiny review hosted-opening retained.model.json --drawing architect.dxf --selection opening.json --json
```

A successful preview creates nothing on disk. It shows the original byte
digest, the selected handle and layer, both endpoints in model coordinates,
the native wall, level and proposal dimensions. Its `planDigest` binds that
exact proposal to the exact saved model, drawing and selection file bytes.
If the proposed native change looks right, supply that digest and an unused
output filename. The command recomputes the plan, runs the normal model
approval and verifies that the only new record is the intended hosted
opening. Neither original file is replaced.

```text
mutiny review hosted-opening retained.model.json --drawing architect.dxf --selection opening.json --approve sha384:<digest> --out reviewed.model.json --json
```

Conflicting interpretations of a layer, unverified bytes, ambiguous handles,
off-axis linework, mismatched levels, adjusted wall bodies, locks and native
placement refusals do not produce an approvable plan. DWG, binary DXF,
curves, nested entities and anything without an exact top-level handle stay
linked in this workflow. The general native underlay reader still supports
linking them normally. The opening is not a designed door or window, an
accepted construction review, or evidence that other CAD layers were
converted. For review of a later CAD revision against an existing accepted
opening, see [CAD opening revision review](CAD-OPENING-REVISION.md).
