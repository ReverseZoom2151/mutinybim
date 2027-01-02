# Scan to walls

A first slice of scan to model (#2272). A point cloud is linked to a model as
a reference. A script cuts it in plan, fits straight wall candidates, places
the ones the person accepts and checks them against the scan. The Showcase
shows it on sheet G-928.

## What a link is

A link is kept by the host, like a linked IFC model. The model stores no
points. A link names:

- the file, by its `sha384:` digest;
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

This slice reads uncompressed LAS 1.2 to 1.4, point formats 0 to 10, and E57,
up to 250 MB and 10 million points. LAZ (compressed) is refused. No new
dependency is added. A run gets a bounded sample: at most 60,000 points, thinned on a
voxel grid that starts at 20 mm and doubles until the sample fits.

### E57

E57 is read by a native reader (`readE57` in `bim-kernel`), written from the
format's public structure. It checks the CRC-32C on every page it reads,
reads the XML section, and decodes each scan's point records. Floats,
integers and scaled integers are read, with the bit-packing codec.

- A link to an E57 file states `m`: the format stores metres. Any other unit
  is refused.
- A file can hold many scans. Each scan's pose (a rotation quaternion and a
  translation) takes it to the file's frame. The link's stated placement is
  applied after that. All scans go into one sample, thinned as for LAS.
- Points whose `cartesianInvalidState` isn't 0 are left out. Colour is kept,
  scaled by the scan's colour limits. A point flagged `isColorInvalid`, or a
  scan without colour in a file with colour, shows grey.
- The root's `coordinateMetadata` is cited as written, like LAS WKT, and never
  read for a unit or datum. `scans` lists each scan's name, record count,
  coordinate encoding, colour and pose.
- Refused, with the reason: scans with spherical coordinates only, codecs
  other than bit packing, versions other than 1.x, page sizes other than
  1024 bytes, and string fields or nested vectors in the point prototype.
  Intensity, time stamps, row and column indices and 2D images are read past
  and not kept.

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
(`packages/bim-script/examples/fixtures/scan-room-synthetic.las`) to every
model it serves. A host passes its own links with `createLocalHost({
pointClouds })`. Set `target: { projectId, modelId }` on each custom file
link. Other models, including working copies with different IDs, cannot
read the file through this provider. An empty list links none.

## What can be brought in

| Source | Today | What is kept |
| --- | --- | --- |
| Uncompressed LAS 1.2 to 1.4 | Linked, read by scripts | Digest, stated unit and placement, cited coordinate records, sample spacing |
| E57 with cartesian points | Linked by a host, read by scripts. Not yet in the local 3D preview | Digest, placement, each scan's pose, cited coordinate metadata, sample spacing |
| Vector plan (PDF, DWG or DXF) | Linked behind the model with `documents.linkCad`. `documents.checkUnderlayAlignment` compares placed walls with it | Its lines, layers and stated scale. A person or a script still places each wall |
| A captured or photogrammetry mesh | Not linked and not measured | An imported mesh can be a part's shape. It is not a survey |
| Gaussian splats, photos | Not read | Process them outside and link the points as LAS |

A replaced file no longer matches its digest and is refused until it is linked
again. The file's own accuracy is never known here: `residualMm`, the sample
spacing and the unmeasured lengths describe the fit, not the survey.

Mesh fitting, photogrammetry and splat display are deferred until someone needs
one and names a source with rights to use it.

## Not in this slice

- Showing the points in plan, section or on a printed sheet.
- A stored deviation record on each placed wall.
- LAZ, PLY and CSV files, and E57 scans with spherical coordinates only.
- Loading an E57 file in the local 3D preview.
- Saving or sharing the local preview as a persistent host link.
- Curved walls, slabs, columns and openings.
