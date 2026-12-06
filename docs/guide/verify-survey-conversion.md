# Verify a prepared survey conversion

    mutiny survey verify-conversion original.e57 --converted selected-scan.las --basis conversion.json
    mutiny survey verify-conversion original.laz --converted uncompressed.las --basis conversion.json

Use an external converter and independently retain the selected original
control points before conversion. For example, a bounded single synthetic E57
scan can be read with [pye57](https://github.com/davidcaron/pye57), which
supports raw points and applying the scan pose. For a LAZ input,
[laspy with a LAZ backend](https://laspy.readthedocs.io/en/latest/installation.html)
can read compressed points and write uncompressed LAS. MutinyBIM does not
install these utilities, execute them, or decode the original compressed points.

The JSON basis is an explicit declaration. Example of a single scan after a
local 90-degree rotation and a translation of 100 m east and 200 m south:

```json
{
  "format": "mutiny-survey-conversion-v1",
  "original": {
    "format": "e57",
    "digest": "sha512:00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000",
    "declaredPoints": 25000,
    "scanIndex": 0
  },
  "converted": {
    "digest": "sha512:11111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111",
    "unit": { "horizontal": "m", "vertical": "m" }
  },
  "source": {
    "unit": { "horizontal": "m", "vertical": "m" },
    "frame": "survey-local-xyz"
  },
  "datum": {
    "projectedCrs": "LOCAL:1001",
    "horizontalDatum": "Synthetic Grid A",
    "verticalDatum": "Synthetic Height A"
  },
  "conversionRef": "synthetic-conversion-A",
  "independentSourceReadRef": "controls-read-independently-A",
  "placement": {
    "rotationRowMajor": [0, -1, 0, 1, 0, 0, 0, 0, 1],
    "translateMm": [100000, -200000, 0]
  },
  "toleranceMm": 1,
  "control": [
    { "id": "A", "sourcePoint": 1, "targetPoint": 1, "originalXyz": [0, 0, 0] },
    { "id": "B", "sourcePoint": 2, "targetPoint": 2, "originalXyz": [4, 0, 0] },
    { "id": "C", "sourcePoint": 6, "targetPoint": 6, "originalXyz": [0, 3, 1] }
  ]
}
```

Replace the sample digests with hashes over the actual files. Point ordinals
are one-based; the E57 scan index is zero-based. For LAZ, use
`original.format: "laz"` and omit the scan index. This checks the declared
full-file count for LAZ and the independently declared selected-scan count for
E57. A projected source in the declared east, north, up frame uses
`declared-projected-enu` and an identity placement. Supply horizontal and
vertical units independently, using `ftUS` for US survey feet, not `ft`.

The review hashes both original files and the basis, checks a bounded original
header, decodes the target LAS, and checks at least three non-collinear declared
source controls against named actual target positions. It reports the measured
residual and refuses scale, shear and reflections in the placement matrix.
Missing input or exact byte mismatch produces no receipt; residual problems
produce a diagnostic receipt and a nonzero exit.

This is not a reprojection, a survey certification, a check of every source
correspondence, or a mesh import. The source control recording, CRS and datum
are declarations to confirm separately. Keep the two original files and the
basis together.
