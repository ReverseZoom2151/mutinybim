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

## Check a cadastral parcel against the saved site

```sh
node packages/bim-cli/bin/mutiny.mjs review cadastral saved.model.json parcel.geojson --digest sha512:<hex> --crs EPSG:2283 [--compare <zone id>] [--level <level id>]
```

The command reads one parcel outline from a GeoJSON or WKT file you keep beside
the model, as evidence. It never adds it to the model.

- **Pinned.** Give the digest recorded for the file (`sha512:`, `sha384:` or
  `sha256:`). Other bytes are refused.
- **Explicit CRS.** The file must be in the projected CRS the saved site uses,
  named as an EPSG code. A GeoJSON must say so in its `crs` member: one
  without it means WGS84 longitude and latitude, which is refused, not
  guessed. WKT has no CRS of its own, so `--crs` names it. Nothing is
  reprojected, and a site with a grid scale factor other than 1 is refused.
- **One ring.** One polygon, one closed outer ring, no holes, 3 to 1,000
  vertices.

It places the ring through the site's saved base point and true north, the same
frame shared coordinates use, and reports the vertices in site and model
millimetres, the area and the perimeter. With `--compare`, it measures how far
the parcel lies from an outlined zone in the model, against `--tolerance-mm`
(default 10). With `--level`, it also prints the `create_zone` edit that would
keep the parcel as a `civil.parcel` zone on that level. That edit is not run:
keeping it is a normal change you make and approve separately.
