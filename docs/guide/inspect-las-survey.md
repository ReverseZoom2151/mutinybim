# Inspect a LAS survey source

    mutiny survey inspect survey.las

The local command reads an uncompressed LAS 1.2–1.4 file in bounded chunks.
It returns JSON with the original SHA-512 digest, point count and record
format, source scales and offsets, the extent of all decoded positions, and
three fixed position samples (first, middle and last when distinct). The
extent is recomputed from actual records and compared to the file's header
extent. No model or survey source is modified.

The points are reported in the file's recorded coordinate units, not converted
to BIM coordinates. The tool does not guess the CRS, datum, unit or orientation.
Recognized WKT and GeoTIFF metadata are cited by their exact record location
and digest so they can be checked in the source. It does not interpret or
certify that metadata. Keep the original file. Consult the ASPRS
[LAS specification](https://github.com/ASPRSorg/LAS) for the source definitions.

Limits are 10,000,000 positions and 250 MB of uncompressed original bytes per
inspection. Unsupported or inconsistent headers are refused. This command
does not interpret classification, color, waveform or extra attributes, or
generate a terrain mesh. LAZ and E57 need a separately made uncompressed LAS
copy with recorded conversion provenance. See
[Verify a prepared survey conversion](verify-survey-conversion.md) to compare
explicit retained controls against that copy.

## Vertex PLY and delimited points

    mutiny survey inspect vertices.ply
    mutiny survey inspect survey.csv --columns 4,2,3 --header
    mutiny survey inspect survey.xyz --columns 2,3,1

For CSV and whitespace-separated XYZ, specify the three one-based columns
in x,y,z order. A header is skipped only with `--header`. CSV supports comma
separators with single-line quoted fields. It does not interpret multiline
records, decimal commas, projected coordinates, or unit labels. Additional
columns are retained in the source digest but are not interpreted.

For PLY 1.0, ASCII and either binary byte order are supported for scalar vertex
tables with explicit `x`, `y`, and `z` names. Mesh faces and other populated
element tables are refused. Export only the vertices for this workflow.
See the [original PLY format description](https://gamma-web.iacs.umd.edu/POWERPLANT/papers/ply.pdf).

The same byte and point limits apply. Lines are limited to 4096 bytes, PLY
headers to 16 KiB, and tables to 64 fields. PLY samples the first, middle and
last distinct positions. CSV and XYZ retain the first and last. All reported
bounds are calculated from the actual points, not from assumptions about their
unit or placement.
