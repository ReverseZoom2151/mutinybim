# Compare two saved discipline milestones

Use the local `mutiny federation` command to reopen architecture and structure,
or any two disciplines, at a retained and a current review milestone. It reads
saved model snapshots and reports planned work and observed field conditions
separately. It never writes to those models or fetches a linked model.

## Prepare the milestone

Start with one plan JSON for each milestone. Plans name a common `projectId`
and `frameId`, a unique `milestoneId`, and `reviewedOn` as YYYY-MM-DD. Keep the
two saved `.model.json` snapshots for each milestone. Their byte hashes must be
the lowercase hexadecimal SHA-256 without a prefix.

Each entry in `sources` records its stable source `id`, native `modelId`, native
`revision`, `contentSha256`, `discipline`, and `registration`. The latter
contains `coordinateSetupId`, `translationMm` as three numbers, and
`rotationDeg`. Supply already reviewed registrations into one local
millimetre frame. This command does not find survey controls or reproject a
coordinate reference system.

A `members` entry contains a stable `id`, `sourceId`, `elementId`, and
`state` (`linked`, `provisional`, or `reviewed`). Reviewed entries include a
`reviewRef`. Each planned `activities` entry has `id`, `title`, `memberIds`,
`start`, and `finish`. Each field `observations` entry has `memberId`, `date`,
`state` (`not-started`, `in-progress`, or `complete`), and `evidenceRef`.
Use an empty array if no activities or observations are known.

For observed playback supply fieldEvidence on each dated claim. The
federation-field-observations example shows the full structure. Match
the subject's sourceId, elementId, sourceRevision and sourceSha256 to
the saved member and source. Its kind is element unless the member's
targetKind explicitly selects zone. Name the artifact id, revision and
sha256 of its original bytes. Give a locator with a page and location,
a location alone, or a message reference. Set fidelity to linked,
provisional or reviewed and completeness to complete or incomplete.
Reviewed evidence needs a reviewRef.

The timeline reports a state only for the latest applicable reviewed,
complete claim with matching bytes and a locator on this exact source
cut. A newer incomplete claim supersedes an earlier one. Older receipts
with only an evidenceRef remain readable with unknown progress.
The 3D view also needs geometry from the pinned source. A missing asset
stays unknown. The file hash cannot authenticate a reviewer's statement.


```sh
mutiny federation prepare retained-plan.json > retained.json
mutiny federation prepare current-plan.json --previous retained.json > current.json
```

Changing a source's bytes or placement invalidates an unchanged review
reference for its selected geometry. Mark those members provisional or supply
the reference for a new review. The milestone hashes bind the contents and
order. They are not signatures or proof of authorization.

## Reopen the comparison

Supply the model paths in the same order as the `sources` in each milestone.
The command refuses a missing or changed snapshot, including one hidden by the
date filter.

```sh
mutiny federation compare retained.json current.json \
  --retained-first architecture-r1.model.json --retained-second structure-r1.model.json \
  --current-first architecture-r2.model.json --current-second structure-r2.model.json \
  --json
```

Each frame uses its milestone's review date unless you supply one shared
`--date YYYY-MM-DD`. In `--mode coordination`, both disciplines are shown.
`--mode planned` shows geometry that the schedule says is underway or done.
`--mode observed` shows only geometry with an observation of work underway or
complete by that date. A planned finish never becomes an observed completion.
The JSON receipt includes model pins, member statuses, referenced evidence,
and the native mesh bounds. Add --field-files '["early.txt","late.txt"]' to
supply the field records explicitly. The command never follows paths
taken from a milestone. Each selected file must match an artifact pin
in one of the two milestones.

Add `--frame retained --out retained.glb` or `--frame current --out current.glb`
for a viewable 3D file. The command refuses to overwrite an existing file.

## Inspect original files in the editor

Open **Coordination playback** from Find a tool. Load the two milestone
receipts, their original model snapshots and the field artifacts. Files
stay local. Select a milestone, choose **Prepare local view**, then switch
**Show** to **Observed by this date**. Move the date before and after the
inspection. Select the other milestone and prepare it again to change
source revisions. The table keeps source fidelity, schedule and field
coverage separate even if 3D is unavailable. Closing the dialog discards
this review session. The active drawing stays unchanged.

Showcase Q-208 shows one verified installation and one missing location.
Run federation-field-observations for a synthetic note comparison. The
script checks supplied text and membership claims. It cannot verify
external model geometry. Use original files in playback to check that.
