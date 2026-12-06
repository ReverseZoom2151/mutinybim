# Review CAD revisions against saved site utilities

Run the read-only local review with the prior CAD file, the revised CAD file, the exact saved Mutiny model, and a JSON basis.

```text
mutiny utility review-cad prior.dxf revised.dxf site.model.json basis.json
```

The basis has schema `civil.cad-utility-revision-basis/v1`. Set `baselineSha512`, `revisedSha512`, and `nativeSha512` to the lowercase SHA-512 digests of the three exact files. Set `datum` to the survey datum or local-control description and `unit` to the metric unit explicitly declared by both drawings (`mm`, `cm`, or `m`). Supply a three-number `offsetMm` to translate the CAD coordinates to the native model frame and the exact native grading `surfaceId` to sample.

Add up to 32 entries to `bindings`. Each entry names one straight native water, sanitary or storm pipe by `segmentId` and a dedicated CAD `layer`. State whether the elevation on that layer represents the survey `invert`, pipe `centerline` or `crown` using `zReference`. The conversion from centerline or crown uses the saved pipe's outer diameter. Use one straight 3D vector per named layer. A 2D layer, no vector, more than one candidate vector, or indeterminate orientation does not produce a revision delta. Metric units must match explicitly. This command does not establish a coordinate transform or validate a survey datum from CAD metadata.

The JSON output identifies each input by hash and reports endpoint elevation and plan shifts against the saved pipe, signed slope in saved pipe order, and cover sampled at each endpoint only. An endpoint outside the selected grading surface has unknown cover. Recorded native invert pairs take precedence over pipe geometry. This is a review of two revisions, not a continuous-cover check or a suitability determination. Known saved links are shown separately. No CAD connections are inferred, no geometry is applied, and no files are written.
