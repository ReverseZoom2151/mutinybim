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
