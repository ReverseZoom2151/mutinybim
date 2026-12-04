# Reopen exact source evidence

Open **Provenance Storybook** and use **Open exact source** on an evidence row.
Choose your own authorized local copy of that revision. Its bytes must match
the evidence digest, even when the file has the same name as a newer version.
The viewer does not look up, share or publish files.

The preview draws only the cited PDF page region or image region. For a
worksheet it shows only the requested A1 cells, not the rest of the sheet or
workbook. Standard unencrypted XLSX sheets and one-sheet UTF-8 CSV files are
supported. A cached formula result is marked as stored, never recalculated.
Unsupported, hidden, mismatched and unavailable sources do not produce a preview.

Claim status and source opening are separate. A prior determination remains
superseded even when its exact file is reopened. A pending OCR claim remains
pending even after its bytes are verified. **Recorded claims disagree** compares
only current direct observations that explicitly share a claim group, decision
scope, value type and unit. This is a notice about the recorded observations,
not an automated reading or selection of the authoritative source.

On Showcase sheet **G-019**, use the packaged synthetic files in
`packages/bim-script/examples/fixtures` to try the workflow:

- `g19-synthetic-drawing.pdf` opens R02, page 2 and its 950 mm region.
- `b01-synthetic-drawing-r01.pdf` opens the superseded R01 region, 800 mm.
- `b01-synthetic-clearances.xlsx` opens Clearances!B2, 900 mm. The selected
  cell does not reveal neighboring cells or the second worksheet.
- Supplying R01 for the R02 row shows **Unreadable** instead of opening the
  old file as the current evidence.

The `drawing-evidence` example authors those same review anchors in a
synthetic model. It does not open or export any file. Opening sources in the
editor changes neither the model nor the private notes attached to decisions.
