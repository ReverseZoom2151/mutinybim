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

## See what an element keeps as IFC and as DXF

```sh
node packages/bim-cli/bin/mutiny.mjs parity saved.model.json --ids wall-1,door-1 --tolerance-mm 1
```

For up to 20 elements that have a 3D shape, the command writes the model to
IFC and each element alone to a millimetre DXF, in memory, then reads both
back with MutinyBIM's own readers. It compares them with the native model in
one frame: model millimetres from the internal origin. Each element gets a
class for each aspect, per format:

- **Identity**: the IFC keeps one object with a GlobalId. A DXF has no object
  identity (`not_carried`); the one-element file is the only link back.
- **Geometry**: the read-back box against the native box, `within_tolerance`
  or `outside_tolerance`, with the largest difference in millimetres.
  `unreadable` when no shape could be read back.
- **Relationships**: in the IFC, containment in the storey named like the
  element's level, and for a door or window the wall it fills an opening in.
  A DXF has neither (`not_carried`).
- **Metadata**: the IFC class, name and property sets. A DXF keeps only the
  layer name (`reduced`).

It also reports the units each file declares, and where a one-element DXF
lands with the exporter's default options: those centre it on the origin, so
it leaves the model frame (`lost`). The comparison itself writes with
centring off.

The DXF geometry comes from the same tessellation the native box is measured
on, so it checks the DXF frame, units and read-back, not a second geometry
kernel. The IFC geometry is built by the IFC writer on its own. Nothing is
saved or written to disk. This is a witness for the selected elements, not a
claim that either exchange is lossless. DWG, 2D plan DXF and turning the IFC
back into model elements are not covered.
