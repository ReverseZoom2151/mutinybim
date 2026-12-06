# Confirm dates in an exact styled Gantt workbook

Run the existing intake first with a layout choosing one sheet, timeline range,
label column, header row, weekly or monthly periods, and the fill legend.

    mutiny schedule gantt program.xlsx --layout layout.json --evidence cells.json --out initial-review.json

A formula header (even if it has a cached result) and a merged header do not
provide independently readable dates. Their timeline bars remain unknown.
Look up a header, label or timeline address in **cellSources** to see why it
needs review. The report retains whether a formula cache was present, the
first matching merged and conditional ranges, and the declared cell, row and
column style indices. The top-left cell of a cited merged range is its anchor,
not a value copied to other cells. An unreadable conditional range is flagged
even where no readable range can be cited. Theme, indexed, automatic, tinted
and inherited fills are not converted into guessed legend colors. The report
does not contain formula text or cached results.

After a reviewer checks the missing dates, add this optional **confirmedDates**
object to the layout JSON. Replace the illustrative digest with the exact
**workbookSha256** in the initial report. Use the same sheet and period.

    "confirmedDates": {
      "workbookSha256": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
      "sheet": "Program",
      "period": "week",
      "headers": [
        { "header": "C2", "start": "2026-01-12", "reviewRef": "program-axis-review-02" }
      ]
    }

Re-run intake with a new report filename. Only named, previously unreadable
header cells can be given dates. This does not fill adjacent cells, reinterpret
the shade of a bar, make a merged body cell readable, or override a date the
workbook already provides. The normal spacing checks can still report
conflicting dates. Revise the workbook and the old confirmations are rejected.

Bars now show whether their date was read directly or explicitly confirmed.
The result preserves the original evidence and the supplied review reference.
A reference is not an authenticated signature. The command does not change the
workbook, add tasks, or infer construction progress. Its retained JSON can also
be reopened by the existing script API.
