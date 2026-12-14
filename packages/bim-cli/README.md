# Mutiny command-line model files

Run `node packages/bim-cli/bin/mutiny.mjs help` from the repository to see
the commands.

## Export a quantity handoff from a saved revision

```sh
node packages/bim-cli/bin/mutiny.mjs export quantities saved.model.json --sheet Q-101 --schedule lower-wall-quantities --revision 1 --out handoff.zip
```

Name the saved sheet and a native class-list takeoff view placed on it. The
command requires the revision you expect. Use `--snapshot-sha256` when you
also have the canonical saved model digest. It refuses to overwrite an existing
package or to print a takeoff that extends past the drawing area.

- `quantities.xlsx` has the schedule as printed, numeric native quantities
  with their units and measured basis, and the contributing element IDs.
- `drawing.pdf` is the complete selected sheet. Scoping the takeoff doesn't
  remove geometry, notes, or other views from that sheet.
- `report.json` records the same rows, the actual contributors, exclusions
  and the snapshot identity. `receipt.json` records the exact size and
  SHA-256 of each artifact.

This is a local estimating handoff, not an issued drawing. Procurement-only
items and PDF measurements are not model quantities. The scope is the selected
schedule's native items and visible quantity columns, not all quantities on the
sheet. Schedules that include linked model rows and sheets requiring
host-supplied image bytes aren't supported by this command.

To try it with synthetic data:

```sh
node packages/bim-cli/bin/mutiny.mjs new test.model.json
node packages/bim-cli/bin/mutiny.mjs run packages/bim-cli/__tests__/fixtures/quantity-package.ts --model test.model.json --apply
node packages/bim-cli/bin/mutiny.mjs export quantities test.model.json --sheet Q-101 --schedule lower-wall-quantities --revision 1 --out test-handoff.zip
python packages/bim-cli/__tests__/fixtures/verify-quantity-package.py test-handoff.zip 5.432
```

The last step is an optional independent verification with OpenPyXL and
PyMuPDF. It reads the workbook and the PDF back and checks them against the
fixture's known dimensions and the recorded hashes.

## Send one coordination finding as BCF with the IFC it is about

For a new paired export from a saved model, use the script API's
`documents.exportBcf`. The worked example on Showcase sheet G-026 is
`npm run example -- coordination-bcf --showcase`. The local command below
uses the same BCF writer to pair with an IFC file already on disk.

```sh
node packages/bim-cli/bin/mutiny.mjs export ifc saved.model.json --out "Sample Warehouse.ifc"
node packages/bim-cli/bin/mutiny.mjs export bcf saved.model.json --ifc "Sample Warehouse.ifc" --list
node packages/bim-cli/bin/mutiny.mjs export bcf saved.model.json --ifc "Sample Warehouse.ifc" --finding "<id from --list>" --view <3D view id> --out finding.bcfzip
```

The command writes one BCF 2.1 topic for one coordination finding. It first
writes the IFC again from the saved model, with the file name, time and
project name recorded in the IFC's own header, and refuses unless every byte
matches. So the IFC must be the one `export ifc` wrote from this model at this
revision. `--list` shows the findings whose elements each have exactly one
object in that file.

The topic selects those objects by IFC GlobalId and records the model
revision and the SHA-256 of the IFC and of the saved model. With `--view`,
it also carries the camera saved on that 3D view: save the view in the editor
looking at the problem, with the projection set to orthographic. The camera
is written in the IFC's own axes, in metres. A perspective view is refused.
Without `--view` the topic is selection only.

It adds no picture, clipping planes or markup, doesn't change the IFC or the
model, never overwrites a file, and doesn't read or write BCF from other
tools. Send the `.bcfzip` with the `.ifc`. Findings that involve a linked
model, or more than 20 elements, can't be sent this way.
