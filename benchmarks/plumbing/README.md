# Saved plumbing studies

Run from the repository root with dependencies installed. Choose a new output directory. Existing files are never overwritten.

```sh
node --import tsx benchmarks/plumbing/verify.mts ./plumbing-study
npm run example -- pipe-slab-crossing --showcase
```

The example checks the saved Showcase P-102 deck before any edits. Cold water `dcw-riser-s3` passes through a modeled bore and sanitary `san-lav3-s4` passes through slab material. The benchmark uses disposable copies of that fixture. It saves and reopens two full native snapshots with the same model and element IDs at different revisions.

* **A** keeps the original riser and adds a study bore for the sanitary branch.
* **B** moves the water riser 300 mm south using a native drag. Both axes intersect solid material before the new openings are coordinated. B moves the water bore with its riser and adds the same sanitary bore as A.

The benchmark checks both slab faces at 3455 and 3658 mm, walks fittings to the upper cold-water run and sanitary stack, and measures 6.354 mm of authored fall over 305 mm on `san-lav3-s5`. It compares every non-water run and fitting from A against B and rejects an A receipt at B. The two fixture levels and slab are fixed throughout.

The synthetic sanitary bore copies the demo bore diameter for comparison only. No adopted criteria, flow, sizing, clearance, cut permission or firestop design are inferred. The crossing check accepts straight native pipes and flat convex top-at-level slabs with convex openings. It does not evaluate fitting bodies, insulation or the pipe envelope. Edge contacts and spans crossing more than one opening remain unresolved.

## Diagram, plan, 3D and takeoff

```sh
node --import tsx benchmarks/plumbing/handoff.mts ./plumbing-handoff
npm run example -- pipe-system-handoff --showcase
```

The example reads the P-101 water riser and P-102 sanitary isometric. A compact riser can group the selected water pipe in a fitting's diagram piece. The receipt records the actual piece ID alongside the pipe ID. Its fingerprints cover selection, axis geometry and engineering inputs. Rendered files require a separate check.

The handoff command adds a water isometric, a drain plan at the branch height and a separate witness level and pipe before making both alternatives. It retains A and B, changes the cold-water demand curve in B, then raises the witness level 100 mm. The independent level avoids detaching equipment on occupied floors. The witness pipe is a disconnected geometric control on the water system. The demand curve change tests input tracking only.

Open the four snapshot files and the corresponding `original`, `baseline`, `demand` and `level` folders. Each folder has a receipt, diagram and plan SVGs with PNG previews, and a four-element GLB with one orthographic PNG per mesh.

* Each receipt matches native diagram entries and measured axis lengths to exact saved IDs and checks the lengths against the world endpoints.
* For every selected pipe, the test reopens the plan SVG and compares pixels near the projected axis with a render omitting the selected record in a temporary copy. The sanitary drop symbol belongs to the elbow, so that comparison removes both after checking their reciprocal link and shared position. The snapshots remain intact.
* Three.js reopens the GLB and checks element IDs, axis alignment and extents. A shaded projection of the indexed triangles shows each selected body. Fittings can trim the body. For example, the sanitary branch has a 305.066 mm axis and about 17 mm of visible straight body between fittings. Neither measure establishes a fabrication cut or procurement quantity.
* The demand change must leave every other record, selected geometry and plan unchanged. Raising the witness level moves that pipe in 3D without changing its plan or length. The other selected pipes remain fixed. A stale revision, incomplete graph or wrong system cannot produce a complete receipt.
