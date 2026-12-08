# Mutiny command-line model files

Run `node packages/bim-cli/bin/mutiny.mjs help` from the repository to see
the commands.

## Bring an IFC file into a model

```sh
node packages/bim-cli/bin/mutiny.mjs import ifc linked.ifc --model office.model.json
node packages/bim-cli/bin/mutiny.mjs import ifc linked.ifc --model office.model.json --apply
```

The first command only previews: what converts, what stays behind as the
linked model and why, and which new levels it would add. `--apply` writes the
model file and keeps the file before as `office.model.json.bak`. The new
elements' ids start with `imp.<key>.`, where the key is the IFC file's name;
bringing the same file in again is refused unless you give another `--key`.
Rooms and some other classes stay on the linked model for now; the preview
says which.

## Open a model file in the editor

```sh
node packages/bim-cli/bin/mutiny.mjs serve office.model.json
```

This starts the local dev server (what `npm run demo` starts) on the file and
prints the editor's address (port 3095 unless you give `--port`). Each change
saved on Main is written back to the file before the editor hears "saved";
the file as it was at start is kept as `office.model.json.bak`. Branches,
copies and saved versions stay in memory and are gone when it stops. It
listens on 127.0.0.1 only. `--no-editor` serves only the model, for
`mutinybim-mcp --model-server ws://127.0.0.1:3095/sync --model <id>`.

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
