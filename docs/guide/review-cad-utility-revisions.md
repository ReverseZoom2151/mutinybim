# Review CAD revisions against saved site utilities

Run the read-only local review with the prior CAD file, the revised CAD file, the exact saved Mutiny model, and a JSON basis.

```text
mutiny utility review-cad prior.dxf revised.dxf site.model.json basis.json
```

The basis has schema `civil.cad-utility-revision-basis/v1`. Set `baselineSha512`, `revisedSha512`, and `nativeSha512` to the lowercase SHA-512 digests of the three exact files. Set `datum` to the survey datum or local-control description and `unit` to the metric unit explicitly declared by both drawings (`mm`, `cm`, or `m`). Supply a three-number `offsetMm` to translate the CAD coordinates to the native model frame and the exact native grading `surfaceId` to sample.

Add up to 32 entries to `bindings`. Each entry names one straight native water, sanitary or storm pipe by `segmentId` and a dedicated CAD `layer`. State whether the elevation on that layer represents the survey `invert`, pipe `centerline` or `crown` using `zReference`. The conversion from centerline or crown uses the saved pipe's outer diameter. Use one straight 3D vector per named layer. A 2D layer, no vector, more than one candidate vector, or indeterminate orientation does not produce a revision delta. Metric units must match explicitly. This command does not establish a coordinate transform or validate a survey datum from CAD metadata.

The JSON output identifies each input by hash and reports endpoint elevation and plan shifts against the saved pipe, signed slope in saved pipe order, and cover sampled at each endpoint only. An endpoint outside the selected grading surface has unknown cover. Recorded native invert pairs take precedence over pipe geometry. This is a review of two revisions, not a continuous-cover check or a suitability determination. Known saved links are shown separately. No CAD connections are inferred, no geometry is applied, and no files are written.

## Preview and save an approved pitch change

For a single unlocked pipe with open ends, use the same four inputs and name the selected pipe. This operation holds the plan coordinates and one endpoint elevation fixed. It refuses to pitch a connected or branched pipe, a conflicting baseline, a revised line whose horizontal placement moved, or a gravity run whose fall reverses. It also refuses if the geometric and recorded inverts disagree. Site drains require a project-recorded slope table covering the pipe size. The command does not choose a code edition or assume a minimum slope.

```text
mutiny utility preview-cad prior.dxf revised.dxf site.model.json basis.json sanitary-1
mutiny utility apply-cad prior.dxf revised.dxf site.model.json basis.json sanitary-1 <planSha512> revised-site.model.json
```

Preview runs the standard script checks and shows the one-pipe change without saving. Review the endpoint elevations and endpoint cover, then copy the exact preview's `planSha512` into the apply command. This is the local operator's explicit instruction, not a signature. The command reopens every pinned input, rechecks the plan using native slope rules, checks the resulting pipe and unrelated records, and publishes only to a new model file. It updates centerline geometry and both recorded inverts together, with no change to links or the source files. This is not a continuous-cover or compliance determination. Importing new pipes, moving endpoints in plan, or changing the connected network is a separate workflow.

## Add a surveyed pipe that was not in the baseline

To create a new native pipe, choose a dedicated revised CAD layer with one 3D vector. The layer must have no prior geometry and cannot already be bound to a native pipe in the review basis. The selected template is an existing pipe on the intended system and level. The new pipe uses the template's native size and material, but does not copy its connections or other recorded values. Choose an unused ID prefix.

```text
mutiny utility preview-new-cad prior.dxf revised.dxf site.model.json basis.json sanitary-1 new-survey-run NEW-SAN invert
mutiny utility apply-new-cad prior.dxf revised.dxf site.model.json basis.json sanitary-1 new-survey-run NEW-SAN invert <planSha512> revised-site.model.json
```

As with the pitch workflow, the plan hash pins all inputs and the exact operation. It saves only to a new file. The router must produce exactly one run with the surveyed endpoints and no changes elsewhere. The command refuses flattened or split lines and exact or partially overlapping duplicates, allowing for coordinate rounding by the CAD reader. It identifies nearby saved pipe endpoints within the model's connector tolerance, but leaves them disconnected. A survey line alone does not establish a connection, clearance, or whole-run cover.

## Explicitly join a new surveyed pipe to one saved end

Use this variant only when the intended junction is known. In addition to the creation inputs, name `start` or `end` on the new vector, the exact saved pipe ID, and `start` or `end` on that saved pipe.

```text
mutiny utility preview-join-cad prior.dxf revised.dxf site.model.json basis.json sanitary-1 new-survey-run NEW-SAN invert start sanitary-1 end
mutiny utility apply-join-cad prior.dxf revised.dxf site.model.json basis.json sanitary-1 new-survey-run NEW-SAN invert start sanitary-1 end <planSha512> joined-site.model.json
```

The two ends must be open, already coincide, face one another and have the same native size, material and system. If the saved invert at the junction is recorded, it must agree with the surveyed invert. Gravity pipes must fall through the joint. The native connection check refuses angled or incompatible ends. Apply creates one pipe and updates only the selected saved endpoint link. Neither pipe snaps, and no other contact becomes a connection. Approval for an open pipe does not approve a join. Tees, branches, valves, fittings and multi-junction adoption are not inferred by this workflow.
