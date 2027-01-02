# Scan to walls

A first slice of scan to model (#2272). A point cloud is linked to a model as
a reference. A script cuts it in plan, fits straight wall candidates, places
the ones the person accepts and checks them against the scan. The Showcase
shows it on sheet G-928.

## What a link is

A link is kept by the host, like a linked IFC model. The model stores no
points. A link names:

- the file, by its `sha384:` digest;
- the file format the person states: `las` or `ply`;
- the unit the person states: `m`, `mm`, `ft` or `us_ft`;
- how the cloud sits in the model: the file's own origin, or a stated
  translation (mm) and rotation (degrees about z);
- `synthetic`, for a made-up demo cloud.

The unit and placement are never read from the file. A LAS file can carry
coordinate system records (GeoTIFF keys or WKT). They are cited with their
record ids and WKT text, and nothing is read from them. A link with no stated
unit or placement is refused. A cloud that lands more than 100 km from the
model's origin is refused: state a translation.

## The file

This slice reads uncompressed LAS 1.2 to 1.4, point formats 0 to 10, and PLY
point clouds, up to 250 MB and 10 million points. LAZ (compressed) is refused.
No new dependency is added. A run gets a bounded sample: at most 60,000 points,
thinned on a voxel grid that starts at 20 mm and doubles until the sample fits.
Both formats share the same limits and sample.

### PLY

A PLY file is read when it is PLY 1.0, written as ASCII or binary
little-endian. The reader takes the `vertex` element's `x`, `y` and `z`, in
any numeric type. When `red`, `green` and `blue` are all there, they become
the sample's colours: `uchar` as written, `ushort` by its high byte, and
`float` or `double` from 0 to 1. Elements after the vertices are skipped.
Elements before them must have a fixed size in a binary file.

These are refused, with the reason:

- big-endian binary PLY. Convert it to little-endian or ASCII outside MutinyBIM;
- a mesh: a file that lists any faces, with or without its vertices. A mesh is
  not a survey here (see the table below);
- a file with no vertices, or over 10 million of them;
- a malformed header: no `format` line first, an unknown line or type, a
  repeated element or property, no `end_header` in the first 64 KiB, or a
  vertex with no `x`, `y` or `z` or with a list property;
- a body that ends early, a value that isn't a number, or a colour out of its
  type's range.

A PLY header has no unit, box or coordinate system. Its comments are not read:
the person states the unit and placement as for LAS. `headerBounds` is the box
of the file's points. The Showcase links the same synthetic room as a binary
PLY copy (`packages/bim-script/examples/fixtures/scan-room-synthetic.ply`,
link `showcase-scan-ply`). G-928 lists both files and the wall candidates each
gives. Run `npm run example -- scan-ply`.

## Compare a local LAS file in 3D

In the live 3D editor, open **Display → Point cloud**. Choose an uncompressed
LAS file up to 8 MiB and select its coordinate unit. Use zero offsets and zero
rotation for a scan already aligned to the model. Otherwise enter the turn
about Z in degrees and the offsets in model millimeters. The kernel applies
the turn first. Select **Load points** and check the count and sample spacing.

For LAS point formats 2, 3, 5, 7, 8 and 10, **Use scan colors** shows
each retained point in its own color. It treats the high byte of each
16-bit RGB channel as sRGB. Clear the checkbox to see all points in
the theme color. Other formats use the theme color automatically.

The viewer draws one point per retained sample. Use **See through surfaces**
to find points behind a wall. Adjust point size and opacity, hide the sample
to compare against the model, or remove it. The overlay is outside selection,
quantities and drawings. The file stays in this tab. Changing branches or
reloading clears it. A host link for a script is separate from this local
preview. Neither workflow establishes survey accuracy.

To compare the same sample as Showcase sheet G-928, use
`packages/bim-script/examples/fixtures/scan-room-synthetic.las`. Select
meters and enter X −60000, Y 92000, Z 0 and turn 0. The synthetic room is
offset from the main building. The sample appears only in the live 3D view.

## In a script

Scripts never open the file. Declare the read and the host sends the sample
with the run, after checking the file against its digest:

```ts
reads: { levels: true, pointClouds: ["showcase-scan"] }, // or pointClouds: true
```

- `building.scanLinks(ctx)`: the linked clouds, without points.
- `building.scanOverlay(ctx, { link })` returns that metadata and the sampled XYZ triples in model millimeters. When available, `colorsRgb` holds RGB bytes in the same order. Run `npm run example -- scan-overlay` for a bounded comparison.
- `building.scanSlice(ctx, { link, at, thickness, level })`: a horizontal cut.
- `building.fitWalls(ctx, cut, spec)`: straight wall candidates, longest first.
  Each has `from`, `to` and `thickness` for `building.wall`. When the scan saw
  only one face, `thickness` is null and the side is the person's to choose.
  The confidence score combines face count, line fit and overlap. A high
  score does not establish the identity or accuracy of the proposed wall.
- `building.fitHorizontalPlanes(ctx, spec)`: candidate floor, ceiling and
  horizontal slab planes sorted by elevation ascending, with fitted elevation,
  RMS residual, point count, 2D footprint `bounds` and `outline` (ready for
  `building.floor` or `building.ceiling`), `areaMm2`, `confidence`, and
  suggested `role` (`"floor"`, `"ceiling"`, or `"horizontal"` when the
  vertical neighborhood is ambiguous). Read-only.
- `building.fitWallOpenings(ctx, spec)`: candidate door, window and cased
  openings from gaps in a wall's scan points (placed wall id or inline
  `{ from, to, thicknessMm?, baseElevationMm?, heightMm? }`). Reports
  `coverage` and `unmeasuredSpans` explicitly so unmeasured ends outside the
  scan's extent are never mistaken for openings. Read-only.
- `building.scanDeviation(ctx, { link, walls, tolerance })`: how far each
  wall's faces sit from the scan, with mean, 95th percentile, largest distance
  and a within/beyond status for nearby sample points. A wall without
  nearby points returns `no_points`. Each wall also lists its `unmeasured`
  lengths, which the status doesn't cover, and `facesSeen`. For a wall on a
  curved path, distances along the wall follow the arc from its start. A scan
  of a straight line between the endpoints leaves the bend unmeasured.

A length is unmeasured when it is longer than `gap` (default 250 mm) and has
no counted point at any height on either face. The points can't say why. It
can be hidden behind something, out of the scanner's reach, an opening, or not
built. One point high on the wall counts for the whole height there.

The worked example is `scan-to-walls` (`npm run example -- scan-to-walls`).
Walls are placed through the normal check, preview and approval.

## On this computer

The local tool server links the Showcase's synthetic room scan
(`packages/bim-script/examples/fixtures/scan-room-synthetic.las`) and its PLY
copy (`scan-room-synthetic.ply`, link `showcase-scan-ply`) to every model it
serves. A host passes its own links with `createLocalHost({
pointClouds })`. Set `target: { projectId, modelId }` on each custom file
link. Other models, including working copies with different IDs, cannot
read the file through this provider. An empty list links none.

## What can be brought in

| Source | Today | What is kept |
| --- | --- | --- |
| Uncompressed LAS 1.2 to 1.4 | Linked, read by scripts | Digest, stated unit and placement, cited coordinate records, sample spacing |
| PLY point cloud, ASCII or binary little-endian | Linked, read by scripts. Big-endian and meshes are refused | Digest, stated unit and placement, sample spacing, RGB when the file has it |
| Vector plan (PDF, DWG or DXF) | Linked behind the model with `documents.linkCad`. `documents.checkUnderlayAlignment` compares placed walls with it | Its lines, layers and stated scale. A person or a script still places each wall |
| A captured or photogrammetry mesh | Not linked and not measured | An imported mesh can be a part's shape. It is not a survey |
| Gaussian splats, photos | Not read | Process them outside and link the points as LAS or PLY |

A replaced file no longer matches its digest and is refused until it is linked
again. The file's own accuracy is never known here: `residualMm`, the sample
spacing and the unmeasured lengths describe the fit, not the survey.

Mesh fitting, photogrammetry and splat display are deferred until someone needs
one and names a source with rights to use it.

## Not in this slice

- Showing the points in plan, section or on a printed sheet.
- A stored deviation record on each placed wall.
- LAZ, E57 and CSV files, and big-endian PLY.
- Loading a PLY file in the live 3D preview (**Display → Point cloud**). It reads LAS only.
- Saving or sharing the local preview as a persistent host link.
- Curved walls, slabs, columns and openings.
