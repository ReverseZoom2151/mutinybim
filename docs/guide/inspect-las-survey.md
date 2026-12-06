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
copy with recorded conversion provenance. PLY and table formats are not
accepted by this command.
