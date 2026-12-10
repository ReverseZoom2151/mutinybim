# Measure between run ends in 3D

Select one native run segment in the 3D model. In **Properties**, under
**Measure between run ends in 3D**, choose **Start** or **End** and select
**Pin first end**. Select the other run segment, choose its end, and select
**Pin second end**. You can also choose the opposite end of the same segment.

The result shows the straight 3D distance, its length in plan, and the
elevation difference. For two straight runs it also shows the angle between the
directions from the chosen ends into their respective runs. A flexible or degenerate run does not provide an angle. Each end uses its
own level to find its elevation in the model. The number follows the model's metric or imperial display units.
It is a centreline measurement, not surface clearance or length along a run.

Pins belong to one saved model revision. Use **Save measurement** to retain
them as a local file, then **Open saved measurement** in the measurement panel
to reopen them. The file pins the exact model and revision, the chosen ends,
and their geometry and level basis. It stores no model records. The inspector
recomputes the readings rather than trusting a number from the file.

Pending edits, missing ends or levels, another branch, a newer revision, and
an altered or rehosted anchor don't produce a distance. Pin the ends again once
the new revision is available. The file is for local review, not a signature
or an access grant. This does not add a drawing dimension, write to the model,
or use linked or mesh picks.

Scripts use the same local receipt through `routes.saveEndMeasurement` and
`routes.reopenEndMeasurement` on authorized saved input. Declare reads for
both runs and their levels. A script that has already staged edits cannot
claim a saved measurement. Run the synthetic proof with
`npm run example -- saved-run-end-measurement --showcase`.
