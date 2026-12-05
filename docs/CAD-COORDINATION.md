# Review a local drawing revision

The local coordination workflow keeps the signed or otherwise authoritative
source files with their authors. A DXF and its matching PDF are a linked pair,
not an editable BIM conversion. Use a separately installed local converter
to prepare a DXF from DWG. This workflow does not write DWG or resolve
references by opening an arbitrary path in a drawing.

## Convert DWG before intake

```text
mutiny cad convert preview architect.dwg --profile local-adapter.json
mutiny cad convert run architect.dwg --profile local-adapter.json --accept <approvalId> --out new-drawing.json
mutiny cad convert extract new-drawing.json --out new-drawing.dxf
```

Only `run` launches a converter. It supplies a private copy of the input and
never routes the original path to the process. It checks the converter files'
hashes and observed version and only writes a new pinned drawing artifact
after a readable DXF comes back. Reuse that JSON with any command taking
`--stored-drawing`, or extract the exact separate DXF. Review and accept any
coordinate alignment as usual. Neither converting nor extracting edits a
model.

A local profile looks like this (replace the paths, arguments, version and
digests with values for your own licensed, trusted installation):

```json
{
  "schema": "mutiny-dwg-adapter/v1",
  "source": { "key": "architecture/A02", "name": "Second floor", "revision": "02", "discipline": "architecture", "status": "received" },
  "adapter": {
    "name": "Firm-approved converter",
    "executable": "/absolute/path/to/your-adapter",
    "sha256": "sha256:<exact lower-case digest>",
    "version": "Exact version line printed by the adapter",
    "versionArgs": ["--version"],
    "args": ["{input}", "{output}"],
    "files": []
  }
}
```

For folder-based converters, use `{inputDir}` and `{outputDir}`. The isolated
input is always `source.dwg` and the expected output is `source.dxf`. List
wrapper files in `files` as `{ "path": "...", "sha256": "..." }` if used.
The host runs the approved adapter with your permissions, not as a security
sandbox. Mutiny passes the reviewed argument list directly to the selected
executable without interpreting it as a shell command. It does not supply
or license a native reader, install software, or upload the drawing.

An optional `--inventory` on both preview and run takes a JSON file with
`schema: "mutiny-dwg-source-inventory/v1"`, `dwgSha256`, `reportedBy`,
`units` (such as `"ft"`, or `null`), and a `layers` array. Use a separate
source inspection to prepare it. Only then can the receipt compare source
and output layers and units. Without it, differences are explicitly unknown.
This is conversion evidence, not proof of geometry fidelity. Verify the
result with the drawing author and keep the original DWG.

### Optional ACadSharp adapter

A standalone PowerShell adapter is available in
[`tools/cad/acadsharp-dwg.ps1`](../tools/cad/acadsharp-dwg.ps1).
It uses a separately obtained [MIT-licensed ACadSharp assembly](https://github.com/DomCR/ACadSharp/blob/master/LICENSE)
to read a local DWG stream and write a new **text DXF**. Nothing bundles,
installs or downloads the assembly for you. This adapter does not replace the
approval step above or add browser DWG support.

Use a PowerShell runtime that can load the assembly you choose. This example
was verified with PowerShell 7.6 and the `lib/net8.0/ACadSharp.dll` file from
[ACadSharp 3.8.67](https://www.nuget.org/packages/ACadSharp/3.8.67).
Before using the profile, review the converter and use trusted originals of
the executable, the wrapper, and the assembly.

```powershell
$exe = (Get-Command pwsh -CommandType Application | Select-Object -First 1).Source
$wrapper = (Resolve-Path tools/cad/acadsharp-dwg.ps1).Path
$dll = (Resolve-Path 'PATH-TO-EXTRACTED/ACadSharp.dll').Path
function Get-Digest($file) { 'sha256:' + (Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant() }
$baseArgs = @('-NoProfile', '-NonInteractive', '-File', $wrapper, '-AssemblyPath', $dll)
$version = (& $exe @baseArgs -Version).Trim()
@{
  schema = 'mutiny-dwg-adapter/v1'
  source = @{ key = 'consultant/plan'; name = 'Received plan'; revision = '01'; discipline = 'coordination'; status = 'received' }
  adapter = @{
    name = 'ACadSharp local adapter'; executable = $exe; sha256 = Get-Digest $exe; version = $version
    files = @(@{path = $wrapper; sha256 = Get-Digest $wrapper}, @{path = $dll; sha256 = Get-Digest $dll})
    versionArgs = $baseArgs + '-Version'
    args = $baseArgs + @('-InputPath', '{input}', '-OutputPath', '{output}')
  }
} | ConvertTo-Json -Depth 9 | Set-Content -Encoding utf8 -LiteralPath local-converter.json
```

Review this profile using `mutiny cad convert preview` before running it.
For a completely synthetic smoke test, call
`pwsh -File tools/cad/verify-acadsharp-dwg.ps1 -AssemblyPath <dll> -WorkDir <new-folder>`.
It writes a real binary DWG with a line and text, converts it twice, verifies
both exact DXF receipts, reopens each output, checks the authored control
dimensions, units and layers, and confirms the DWG was unchanged. Output
headers can contain different timestamps across otherwise equivalent runs.
The receipt always pins the emitted bytes of **that run**, not a promise of
bit-identical future output. DXF text retained by the converter is not
necessarily read as linework by this intake.

## Intake and the shared frame

Run the standalone editor with `BIM_DEV_PINNED_DRAWINGS_DIR` set to a private
local folder. The option is available only in the in-process loopback demo.
Open a level plan, choose **Spaces → Add drawing**, and put in the matching
DXF, PDF page, shared document ID and revision. Optional referenced drawing
bytes must be selected by the operator. Supply declared paths in file order
if the references live in different folders under the same name.

Give corresponding control points in both drawing formats and the shared
frame, a tolerance, and a vertical datum. Inspect the residuals, linked layers
and reference-coverage notices. Failed residuals are not accepted. DXF
geometry comes from supported model-space vectors. A reference can be pinned
without having its geometry compared. PDF preview shows supported vectors
from the selected page, not a reconstruction of every printed object.

Use **Approve and place both** for the current drawing pair. Use **Save for
revision review** for the proposed next pair. Saving is explicit and writes
the accepted coordinate sidecars, not a model change. Existing pinned
calibration cannot be silently edited in place.

## Review and replace, without editing the author files

Use a saved native model file and the drawing artifacts from the local
store. The UI lists the long receipt and coordinate IDs after saving. A
`drawing:<digest>` receipt is stored as `drawing-<digest>.json`, with its
original bytes. A `drawing-setup:<digest>` setup is stored as
`setup-<digest>.json`. Keep both pairs and their source files.

```text
mutiny cad coord init review.cad.json --model original.model.json --stored-drawing R01-DXF.json --coordinates R01-DXF-setup.json --pdf-drawing R01-PDF.json --pdf-coordinates R01-PDF-setup.json --underlay cad-v1 --pdf-underlay pdf-v1
mutiny cad coord review review.cad.json --stored-drawing R02-DXF.json --coordinates R02-DXF-setup.json --pdf-drawing R02-PDF.json --pdf-coordinates R02-PDF-setup.json --grid-mm 0.1 --targets targets.json --json
mutiny cad coord replace review.cad.json --accept <approvalId> --by <reviewer> --note <reason> --underlay cad-v2 --pdf-underlay pdf-v2
mutiny cad coord status review.cad.json --json
mutiny cad coord schedule review.cad.json --out openings.json
mutiny cad coord model review.cad.json --out accepted.model.json
```

In the example, `R01-DXF.json` and the other short names stand for the exact
files from the local store. The optional target file is an array of native
element IDs and roles (`structural` or `installation`). A target can name
reviewed drawing feature IDs and a `min`/`max` envelope in model millimetres.
Intersections are candidate impacts, not a clash certification.

The preview names affected findings and accepted opening rows that would
leave the schedule. It does not change current standings or schedule rows.
Use the `approvalId`, not the component drawing's diff ID, after the
reviewer sees the suggested changes. A register edit after this review
requires a new review. Both original files and their
accepted coordinate evidence are checked again. One native revision places
the new pair and hides the old one. The local project retains both prior
underlays and the decision history. It never writes the original model input.

Use `track`, `decide`, and `reopen` to keep a location, owner, discipline
and exact inputs for each issue or opening. The schedule omits open,
rejected and stale issues, including when a drawing or native contributor
is superseded. `cad coord help` shows the exact arguments.

## Next steps

- Choose sheets and exact revised sources in a [local discipline handoff](COORDINATION-HANDOFF.md).
- Open the current and prior saved frames in [coordination playback](COORDINATION-PLAYBACK.md).
- See sheet **Q-208** in Showcase. Ask `bim_script_reference` for `coordination-review`,
  `documents.reviewDrawingBasis`, or `documents.reviewDrawingChange` to try
  the script side. Those helpers report on supplied evidence. They do not
  substitute for the host's approval, file access or publication controls.
