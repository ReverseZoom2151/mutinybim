# SPDX-License-Identifier: Apache-2.0
# Optional integration test. Generates a synthetic DWG, never reads a project.
[CmdletBinding()]
param(
  [Parameter(Mandatory)] [string] $AssemblyPath,
  [Parameter(Mandatory)] [string] $WorkDir
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$dll = (Resolve-Path -LiteralPath $AssemblyPath).Path
$adapter = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'acadsharp-dwg.ps1')).Path
$cli = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../packages/bim-cli/bin/mutiny.mjs')).Path
$pwsh = (Get-Command pwsh -CommandType Application | Select-Object -First 1).Source
$root = [System.IO.Path]::GetFullPath($WorkDir)
if (Test-Path -LiteralPath $root) { throw 'Choose a new test directory.' }
[System.IO.Directory]::CreateDirectory($root) | Out-Null
$dwg = Join-Path $root 'synthetic.dwg'
$dxf = Join-Path $root 'synthetic.dxf'
$dxfRepeat = Join-Path $root 'synthetic-repeat.dxf'
$inventoryPath = Join-Path $root 'inventory.json'
$profilePath = Join-Path $root 'profile.json'
$receiptPath = Join-Path $root 'conversion.json'
$repeatPath = Join-Path $root 'conversion-repeat.json'
function Get-Digest([string] $Path) {
  return 'sha256:' + (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}
function Save-Json([string] $Path, [object] $Data) {
  [System.IO.File]::WriteAllText($Path, ($Data | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))
}
function Invoke-Converter([string[]] $CliArgs) {
  $result = & node $cli cad convert @CliArgs
  return ($result -join [Environment]::NewLine | ConvertFrom-Json)
}

Add-Type -Path $dll
$doc = [ACadSharp.CadDocument]::new([ACadSharp.ACadVersion]::AC1027)
$doc.Header.InsUnits = [ACadSharp.Types.Units.UnitsType]::Millimeters
$geometry = [ACadSharp.Tables.Layer]::new('TEST-GEOM')
$annotations = [ACadSharp.Tables.Layer]::new('TEST-NOTES')
$doc.Layers.Add($geometry)
$doc.Layers.Add($annotations)
$line = [ACadSharp.Entities.Line]::new([CSMath.XYZ]::new(1200, 900, 0), [CSMath.XYZ]::new(4200, 4900, 0))
$line.Layer = $geometry
$doc.Entities.Add($line)
$label = [ACadSharp.Entities.TextEntity]::new('Synthetic DWG fixture')
$label.Layer = $annotations
$label.InsertPoint = [CSMath.XYZ]::new(1200, 900, 0)
$label.Height = 120
$doc.Entities.Add($label)
$dwgWriter = [ACadSharp.IO.DwgWriter]::new($dwg, $doc)
try { $dwgWriter.Write() } finally { $dwgWriter.Dispose() }
$sourceSha = Get-Digest $dwg

$inspectArgs = @('-NoProfile', '-NonInteractive', '-File', $adapter, '-AssemblyPath', $dll, '-Version')
$version = (& $pwsh @inspectArgs).Trim()
Save-Json $profilePath ([ordered]@{
  schema = 'mutiny-dwg-adapter/v1'
  source = @{ key = 'sample-controls'; name = 'Synthetic DWG'; revision = '01'; discipline = 'coordination'; status = 'reference' }
  adapter = @{
    name = 'ACadSharp opt-in adapter'; executable = $pwsh; sha256 = Get-Digest $pwsh; version = $version
    files = @(@{path = $adapter; sha256 = Get-Digest $adapter}, @{path = $dll; sha256 = Get-Digest $dll})
    versionArgs = $inspectArgs
    args = @('-NoProfile', '-NonInteractive', '-File', $adapter, '-AssemblyPath', $dll, '-InputPath', '{input}', '-OutputPath', '{output}')
  }
})
# This witness comes from the controlled authored inputs, not from assumptions about a foreign DWG.
Save-Json $inventoryPath @{
  schema = 'mutiny-dwg-source-inventory/v1'; dwgSha256 = $sourceSha; units = 'mm'; layers = @('TEST-GEOM', 'TEST-NOTES')
  reportedBy = 'Known synthetic line, text, units and assigned layers'
}
$shared = @($dwg, '--profile', $profilePath, '--inventory', $inventoryPath)
$preview = Invoke-Converter (@('preview') + $shared)
if ($preview.original.signature -ne 'AC1027' -or $preview.original.dwgSha256 -ne $sourceSha) { throw 'The preview did not pin the original binary DWG.' }
$result = Invoke-Converter (@('run') + $shared + @('--accept', $preview.approvalId, '--out', $receiptPath))
$repeat = Invoke-Converter (@('run') + $shared + @('--accept', $preview.approvalId, '--out', $repeatPath))
if ($result.job.approvalId -ne $preview.approvalId -or $repeat.job.approvalId -ne $preview.approvalId) {
  throw 'Both conversion receipts must refer to the same approved job.'
}
$both = @(
  @{ Receipt = $result; Package = $receiptPath; Output = $dxf },
  @{ Receipt = $repeat; Package = $repeatPath; Output = $dxfRepeat }
)
foreach ($run in $both) {
  if ($run.Receipt.coverage.unitAssessment -ne 'same' -or @($run.Receipt.coverage.layersAbsentFromDxf).Count -ne 0) {
    throw 'The DXF lost the synthetic source units or assigned layers.'
  }
  $extracted = Invoke-Converter @('extract', $run.Package, '--out', $run.Output)
  if ($run.Receipt.outputDigest -ne $extracted.outputDigest -or (Get-Digest $run.Output) -ne $run.Receipt.outputDigest) {
    throw 'The extracted DXF does not match that run''s exact output bytes.'
  }
}
if ((Get-Digest $dwg) -ne $sourceSha) { throw 'The source DWG changed.' }
# Verify independently of the Mutiny intake reader and against the known fixture, not a byte header alone.
foreach ($run in $both) {
  $reader = [ACadSharp.IO.DxfReader]::new([string] $run.Output, $null)
  try { $readBack = $reader.Read() } finally { $reader.Dispose() }
  $lines = @($readBack.Entities | Where-Object { $_ -is [ACadSharp.Entities.Line] })
  $labels = @($readBack.Entities | Where-Object { $_ -is [ACadSharp.Entities.TextEntity] })
  if ($lines.Count -ne 1 -or $labels.Count -ne 1 -or
      $readBack.Header.InsUnits -ne [ACadSharp.Types.Units.UnitsType]::Millimeters) {
    throw 'The extracted DXF does not have the expected line, annotation or drawing unit.'
  }
  $readLine = $lines[0]
  $readLabel = $labels[0]
  if ($readLine.Layer.Name -ne 'TEST-GEOM' -or
      $readLine.StartPoint.X -ne 1200 -or $readLine.StartPoint.Y -ne 900 -or
      $readLine.EndPoint.X -ne 4200 -or $readLine.EndPoint.Y -ne 4900 -or
      $readLabel.Layer.Name -ne 'TEST-NOTES' -or $readLabel.Value -ne 'Synthetic DWG fixture') {
    throw 'The extracted DXF does not preserve the synthetic line or annotation.'
  }
}
[ordered]@{
  adapter = $version; dwgSha256 = $sourceSha; dxfSha256 = $result.outputDigest; repeatDxfSha256 = $repeat.outputDigest
  repeatedControlsMatch = $true; sameOutputBytes = $result.outputDigest -eq $repeat.outputDigest
  units = $result.coverage.dxfUnit; layers = $result.coverage.dxfLayers
  outputs = @($dxf, $dxfRepeat)
} | ConvertTo-Json -Depth 10
