# Review coordination across models and dates

A milestone pins a named set of local Mutiny model snapshots to a shared
coordinate frame. You can compare milestones without updating the author's
drawings or the model open in the editor. This workflow does not link hosted
projects, issue sheets, verify a designer's approval or infer actual progress.

## Prepare a milestone

1. Save each discipline's head as its own native `.model.json` file. For each
   file, record its model ID, revision and lowercase SHA-256 of the file bytes.
   Export again to get a new revision. Do not edit the existing file in place.
2. Make a milestone plan. It names one project, coordinate frame, milestone and
   review date. Give each source a stable ID, its file digest and its reviewed
   origin/rotation in the common **local** frame. Keep projected survey
   coordinates in the site's coordinate record rather than in mesh vertices.
   Give each selected element a stable milestone member ID and mark it
   `linked`, `provisional` or `reviewed`. A reviewed member needs an evidence
   reference. Document both the coordinate review and the element review.
3. Keep activities and field observations in different lists. A planned
   activity names start and finish dates and its members. An observation names
   one member, a date, an observed state and an evidence reference. With no
   observation, actual progress is unknown, even after the planned finish.

Use the local CLI:

```text
mutiny coordinate preview plan.json --out concept.json
mutiny coordinate preview next-plan.json --previous concept.json --out coordinated.json
mutiny coordinate stages coordinated.json --sources sources.json --json
mutiny coordinate frame coordinated.json --sources sources.json --date 2027-01-15 --mode observed --confirm <review-digest> --out observed.glb
```

`sources.json` maps each source ID to its relative native-model filename.
`stages` proposes planned activities from exact snapshots that contain dated
construction stages. It does not update the plan. `frame` checks the exact
review digest and snapshots before producing a GLB and adjacent JSON
receipt. The receipt names unavailable geometry. Neither file overwrites a
previous output.

## Inspect in the editor

In the Building Model editor, open **Manage → Coordination playback**.
Choose one or more milestone receipts from the same project and frame, then
choose their model files. Files are read in this tab, not uploaded. The editor
matches source bytes by digest and reports unavailable sources by name.

Select a milestone and press **Prepare local view**. Inspect all coordinated
geometry, planned geometry due by a selected date, or geometry with a dated
site observation. Use the date field or play through the milestone's event
dates. The source and activity table stays available when the browser cannot
render 3D. Reopen a previous milestone using the exact files for that milestone.

The local playback preview accepts up to 1,500 selected members and 128 MB of
snapshots. Use the CLI for larger frames. Missing, linked or provisional
geometry is not a clearance or sign-off.
## Inspect cross-source candidates

Open **Manage → Coordination playback** in the local editor. Open Showcase Q-208 for the exercise and use **Load shifted discipline sample**, or load your own exact milestone receipt and authorized native model snapshots. Choose a date, mode and visible disciplines. The horizontal section is visual only. It never cuts the measured bodies.

Select **Inspect cross-source candidates**. The report keeps the exact milestone digest, both source model and element revisions, coordinate setup IDs, review references and a labeled bounds locator. The search distance is only a radius for finding potential neighbors. It is not a clearance rule.

Simple supported native solids use the same convex penetration and distance functions as coordination lint. Other shapes use transformed mesh bounds, and a linked bound is never reported as a measured solid. Missing inputs, date/discipline exclusions and calibrated 2D references stay visible as coverage. Underlay coordinates are not extruded or fetched. The sample independently checks an 80 mm native overlap and a 20 mm native gap, one linked-bounds candidate and one absent discipline source. No case grants clearance. The inspection is limited to 240 selected bodies and displays at most 120 candidates. Narrow the date or discipline selection if necessary.

For local files a shell can run:

```sh
mutiny coordinate inspect milestone.json --sources source-files.json --date 2027-01-20 --search-mm 50 --json
```

The `federated-clash-review` worked script exercises the same function through the existing core tools. For actual pinned sources use `documents.federationInspection` with the receipt, selected source IDs, the original native JSON texts and the same dated search options. No inspection rewrites the models, milestone or drawing references.
### Compare service geometry against a pinned linked model

In **Manage → Coordination playback**, load the service clearance sample. The
separately authored structural wall is rotated and translated into the common
frame. The crossing rectangular duct has a measured 200 mm overlap, another
has a measured 40 mm gap, and a round duct appears only as a bounds candidate.
An unavailable source remains marked as missing. Check **Linked geometry**
to compare the same sources using bounds only or supported pinned solids.

For your own local files, load the exact milestone receipt and authorized
native snapshots. Choose **Measure supported pinned native solids**, or pass
`--linked-geometry pinned-solids` to `mutiny coordinate inspect`. In a kit
script pass `linkedGeometry: "pinned-solids"` with `documents.federationInspection`.
The report includes the exact model and revision pins, coordinate registrations
and prior milestone digest. Measuring linked geometry does not accept or
approve a linked member. Other link policy and review status remain unchanged.

The additional service coverage measures the native body of a level rectangular
duct segment, provided the segment has no external insulation or flex geometry
and the native body and the federation mesh have matching bounds. Unsupported
fittings, round or oval sections, external IFC/link files without native geometry
and missing data are not measured as solids. The search distance limits what
is reported. An empty candidate list never establishes clearance.
