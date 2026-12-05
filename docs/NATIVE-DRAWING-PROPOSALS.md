# Propose native elements from a reviewed DXF

A drawing can stay linked without turning into editable BIM. The local
coordination CLI can preview a bounded native subset after the exact bytes,
layer, model, level, control points and site datum have been reviewed. The
same original bytes and coordinate pins are re-read when applying.

Map layers by exact name. The geometry is only interpreted according to that
reviewed rule and the selected local feature keys.

| Mapped kind | Supported source and required reviewed facts |
| --- | --- |
| `wall` | Straight two-point centreline, typed thickness and height. |
| `slab` | Isolated closed straight outline, typed thickness. Other closed outlines overlapping its envelope remain unresolved instead of becoming guessed holes. |
| `room` | Simple closed straight outline, explicit number and name in `roomLabels` for its exact feature. Adjacent rooms may share an edge. Overlapping mapped or native rooms and duplicate numbers on the level are refused. |
| `grid` | Straight two-point axis and one explicit unique label. Map one line to each label. |
| `frame_member` | Straight beam span, exact stored beam type with its native class and authored profile, and explicit top offset from the storey. The beam inherits that type's values. A drawing label never supplies a material, section, grade or load. |
| `equipment` | A deliberate two-point insertion marker. Its first point is the insertion and its second establishes direction. Supply the exact stored part type and base offset. It does not interpret CAD block symbols or create or connect a type. |
| `route` | Straight two-point centreline, exact existing duct or pressure-pipe system, explicit centreline offset, and a rectangular duct, round duct or round pipe section. Pipe material is explicit. No fittings, connections, inferred slope, insulation or equipment selection. |

Lengths carry an explicit length unit. The source must declare units and the
selected geometry must match the chosen storey's Z within 0.01 mm. No
arcs, nested blocks, INSERTs, Xrefs, text, dimensions, turns, gravity runs or
equipment symbols are materialized. They stay linked or get a source
finding. The preview refuses a selected set if the actual native commands
would alter any previous element, connection or setting, move a checked
pose, or create unplanned records.

An empty mapping `select` lists candidates without authorizing any placement.
To prepare a native batch, list the exact `localKey` of each feature you want.
If any selected feature is unsupported, the preview offers no approval ID. A
pending ID pins the source bytes and acceptance, commands, selection and local
model head. Run the separate `apply-native` action with that ID, the reviewer
and a reason. The local file keeps every approved native element's source
feature and retains the original underlay. Your source model and drawings are
not overwritten. This does not merge a proposal into a live hosted model.

For room outlines, first list candidates with `select: []`. Then provide
confirmed identity for each outline independently.

```json
{
  "layers": [{ "layer": "ROOM-OUTLINE", "kind": "room" }],
  "select": ["handle:A1"],
  "roomLabels": [{ "localKey": "handle:A1", "number": "102", "name": "Assembly" }]
}
```

Room proposals create ordinary native architectural room records. The
kernel computes area from the reviewed outline. A CAD label, embedded
area table, adjacent geometry or matching name is not evidence of room
use, wall coverage, occupancy, egress or an authoritative net area.

A manually authored equivalent uses the same native commands as the script
kit's `building.grid`, `building.beam`, `equipment.place` and `routes.along`.
The local CLI owns the original DXF bytes and review receipt, so the script
kit does not confer drawing approval.

## Run the synthetic example

This creates one test drawing in centimetres, uses an accepted 90° rotation
and an offset onto a 3.2 m storey, and supplies dimensions in centimetres,
metres, millimetres and inches. Use `--extended` for all kinds, or omit it
to repeat the wall/slab-only example.

```sh
node --import tsx tools/cad-coordination/native-drawing-example.mts ./cad-native-demo --extended
node packages/bim-cli/bin/mutiny.mjs cad coord init ./cad-native-demo/project.cad.json --model ./cad-native-demo/base.model.json --receipt ./cad-native-demo/receipt.json --coordinates ./cad-native-demo/coordinates.json --bytes ./cad-native-demo/drawing.dxf --underlay reviewed-drawing
node packages/bim-cli/bin/mutiny.mjs cad coord propose-native ./cad-native-demo/project.cad.json --receipt ./cad-native-demo/receipt.json --coordinates ./cad-native-demo/coordinates.json --bytes ./cad-native-demo/drawing.dxf --mapping ./cad-native-demo/mapping.json --json
```

If the reported selection is right, substitute its exact non-null
`approvalId` for `PREVIEW_ID`, then confirm and export a separate model.

```sh
node packages/bim-cli/bin/mutiny.mjs cad coord apply-native ./cad-native-demo/project.cad.json --accept PREVIEW_ID --by "Local reviewer" --note "Approve just the illustrated native selection"
node packages/bim-cli/bin/mutiny.mjs cad coord model ./cad-native-demo/project.cad.json --out ./cad-native-demo/native.model.json
python tools/cad-coordination/check-native-drawing-example.py ./cad-native-demo
```

The check independently decodes the synthetic data and rotation. The extended
result has seven new native records and no changes to the earlier types,
systems or paths. The original annotation remains only in the linked drawing.
Showcase Q-208 describes this workflow as review material, not an issued document.
