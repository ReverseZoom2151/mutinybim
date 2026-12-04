# Inspect a drawing bundle before using it

The local drawing-bundle command records the package you were given. It keeps
each file in its own logical slot, even if its exact bytes also appear in
another slot or bundle. Neither pinning nor inspection edits the model.

Place a manifest beside the package's folders. Declare each file explicitly
with its path relative to the manifest. For example:

```json
{
  "bundleId": "Coordination drawings",
  "revision": "02",
  "files": [
    { "path": "plans/review.dxf", "role": "drawing" },
    { "path": "refs/frame.dxf", "role": "asset" },
    { "path": "plots/review.pdf", "role": "pdf-fallback" }
  ]
}
```

```sh
mutiny cad bundle pin bundle.json --store ./drawing-pins --json
mutiny cad bundle inspect sha256:<receipt-digest> --store ./drawing-pins --json
```

Pinning keeps the original file bytes and a receipt identifying the package,
revision and sorted slots. Inspecting reopens that exact receipt and verifies
all the original hashes. The tool does not overwrite the source directory.
Use a private local store for work that is not already public.

Each DXF declaration resolves relative to the slot that made it. If
`refs/frame.dxf` declares `details/joists.dxf`, the report asks for
`refs/details/joists.dxf` rather than choosing a file with the same basename
elsewhere. It reports dependencies outside the bundle, repeated cycles, and
formats it cannot inspect. It does not go looking on disk or on the network
when a reference is missing.

The supported declarations come from the DXF BLOCK, IMAGEDEF, STYLE and
PLOTSETTINGS records. A report that says all inspected declarations are pinned
does not certify full CAD or PDF rendering. Binary DWG, software-specific
asset search paths and third-party plug-in data are not interpreted. Finding
an original fallback PDF never makes missing CAD coverage complete.

For a report-only script, call `documents.inspectDrawingBundle` with the
manifest and explicitly supplied UTF-8 or Base64 bytes. It returns a
proposed receipt, not a stored pin. See Showcase **Q-209** or
`npm run example -- drawing-bundle-review`. The latter intentionally
previews a separate synthetic notes sheet.

The DXF record definitions are in Autodesk's
[BLOCK](https://help.autodesk.com/cloudhelp/2024/ENU/AutoCAD-DXF/files/GUID-66D32572-005A-4E23-8B8B-8726E8C14302.htm),
[IMAGEDEF](https://help.autodesk.com/cloudhelp/2020/ENU/AutoCAD-DXF/files/GUID-EFE5319F-A71A-4612-9431-42B6C7C3941F.htm),
[STYLE](https://help.autodesk.com/cloudhelp/2021/ENU/AutoCAD-DXF/files/GUID-EF68AF7C-13EF-45A1-8175-ED6CE66C8FC9.htm), and
[PLOTSETTINGS](https://help.autodesk.com/cloudhelp/2020/ENU/AutoCAD-DXF/files/GUID-1113675E-AB07-4567-801A-310CDE0D56E9.htm) references.
