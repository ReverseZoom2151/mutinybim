# Propose native walls and slabs from a reviewed DXF

A drawing can stay linked without turning into editable BIM. The local coordination CLI can preview a small native subset once the drawing's exact bytes, layer, model, level, control points and site datum have been reviewed. The same retained drawing and coordinate pins are re-read when applying.

Map layers by exact name. A wall rule must have a thickness and height in explicit length units and a straight two-point centreline. A slab rule must have a thickness and an isolated closed straight outline in the accepted level plane. The planner uses the kernel's native wall and slab commands and refuses the batch if they would make other edits. Slabs that could intersect or enclose another closed outline's envelope are left unresolved rather than guessed as solid or perforated. There is no conversion of holes, arcs, Xrefs, text, dimensions, room boundaries, equipment or routes in this slice. Unsupported geometry stays linked or is called out by the source receipt. The source must declare units, selected geometry must meet the chosen storey's Z within 0.01 mm, and the alignment and source receipt cannot be silently replaced.

An empty mapping `select` lists candidates without authorizing any placement. To prepare a native batch, list the exact `localKey` of each feature you want. If any selected feature is unsupported, the preview offers no approval ID. A pending ID pins the source bytes and acceptance, native commands, selection and local model head. Run the separate `apply-native` action with that ID, the reviewer and a reason. The local coordination file records the created element-to-feature links and retains the original underlay. Your source model and drawings are not overwritten. The CLI does not merge a proposal into a live hosted model.

## Run the synthetic example

This creates a test drawing in centimetres, uses an accepted 90° rotation and an offset onto a 3.2 m storey, and supplies dimensions in centimetres, metres and millimetres. Nothing outside the demonstration directory changes.

```sh
node --import tsx tools/cad-coordination/native-drawing-example.mts ./cad-native-demo
node packages/bim-cli/bin/mutiny.mjs cad coord init ./cad-native-demo/project.cad.json --model ./cad-native-demo/base.model.json --receipt ./cad-native-demo/receipt.json --coordinates ./cad-native-demo/coordinates.json --bytes ./cad-native-demo/drawing.dxf --underlay reviewed-drawing
node packages/bim-cli/bin/mutiny.mjs cad coord propose-native ./cad-native-demo/project.cad.json --receipt ./cad-native-demo/receipt.json --coordinates ./cad-native-demo/coordinates.json --bytes ./cad-native-demo/drawing.dxf --mapping ./cad-native-demo/mapping.json --json
```

If the reported selection is right, substitute its exact non-null `approvalId` for `PREVIEW_ID`, then confirm and export a separate model file.

```sh
node packages/bim-cli/bin/mutiny.mjs cad coord apply-native ./cad-native-demo/project.cad.json --accept PREVIEW_ID --by "Local reviewer" --note "Approve just the illustrated wall and isolated slab"
node packages/bim-cli/bin/mutiny.mjs cad coord model ./cad-native-demo/project.cad.json --out ./cad-native-demo/native.model.json
python tools/cad-coordination/check-native-drawing-example.py ./cad-native-demo
```

The example places a 2.0 m wall at model XY (1000, 2000) → (1000, 4000) mm, with 200 mm thickness and 3000 mm height, and an isolated 2.0 × 1.0 m slab. The annotation remains only in the linked drawing. Showcase Q-208 describes this workflow as review material, not an issued document.
