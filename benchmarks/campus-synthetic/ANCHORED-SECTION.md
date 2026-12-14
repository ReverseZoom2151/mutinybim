# Synthetic campus section package witness

Run from the repository root with installed dependencies.

```sh
node --import tsx benchmarks/campus-synthetic/verify-anchored-section.mts
```

This on-demand check extends the sampled campus matrix with a Data Hall
section and a two-building print package. It does not replace the Showcase
seed or the Studio sections. It stages three drawing records and a normal
Storybook provenance note through the native script check and applies them
as a synthetic human to a disposable local revision. The original seed hash
must remain unchanged.

- The new East–West section follows grid DB and references the stored Data
  Hall plan. It uses the Data Hall phase and puts the extended head inside
  the plan crop. Its `A-153` marker appears on that plan but not on the Studio
  plan. The section shows grids D1–D6, and the renderer's cut fill matches the
  Hall slab's independently calculated X interval and 254 mm thickness to
  within 0.1 mm. The existing Studio section is a negative control for that
  projected cut. Both source slabs still use the same `L1` datum.
- The package contains Studio `A-201` followed by Data Hall `A-153`, in that
  explicit non-sorted order. It reopens the two-page PDF and both one-page
  PDFs, decodes their vector streams and compares the corresponding page
  digests. A missing sheet is refused and does not fall back to printing all
  sheets.
- The JSON result has revisions, selected IDs, digest evidence and measured
  times for the seed, staging, SVG and PDF work. Times are observations, not
  performance gates. PDF metadata can differ between executions, so the file
  digest is a receipt for that run, not a golden digest.

The fixture proves only these specific geometry and saved view references.
It does not prove a building ownership boundary from a crop, issue a sheet,
export IFC, run an engineering analysis or verify regulatory design.
