# SPDX-License-Identifier: Apache-2.0
# Optional external adapter invoked only by the approved local converter profile.
[CmdletBinding(DefaultParameterSetName = 'Convert')]
param(
  [Parameter(Mandatory)] [string] $AssemblyPath,
  [Parameter(Mandatory, ParameterSetName = 'Inspect')] [switch] $Version,
  [Parameter(Mandatory, ParameterSetName = 'Convert')] [string] $InputPath,
  [Parameter(Mandatory, ParameterSetName = 'Convert')] [string] $OutputPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -Path (Resolve-Path -LiteralPath $AssemblyPath).Path
if ($Version) {
  $identity = [ACadSharp.CadDocument].Assembly.GetCustomAttributes(
    [System.Reflection.AssemblyInformationalVersionAttribute], $false
  )[0].InformationalVersion
  [Console]::WriteLine("ACadSharp $identity")
  return
}

$source = (Resolve-Path -LiteralPath $InputPath).Path
$target = [System.IO.Path]::GetFullPath($OutputPath)
if ([System.IO.Path]::GetExtension($source) -ne '.dwg' -or [System.IO.Path]::GetExtension($target) -ne '.dxf') {
  throw 'Select a DWG input and a new DXF output.'
}
$notice = [ACadSharp.IO.NotificationEventHandler] {
  param($Sender, $EventArgs)
  if ($EventArgs.NotificationType -ne [ACadSharp.IO.NotificationType]::None) {
    # Use only the notification kind here. Raw messages may contain project details.
    [Console]::Error.WriteLine("ACadSharp: {0}", $EventArgs.NotificationType)
  }
}
$inputStream = [System.IO.File]::Open($source, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read)
try {
  $document = [ACadSharp.IO.DwgReader]::Read($inputStream, $notice)
} finally {
  $inputStream.Dispose()
}
$outputStream = [System.IO.File]::Open($target, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write)
try {
  # Only text DXF can be independently inventoried by the current Mutiny reader.
  $writer = [ACadSharp.IO.DxfWriter]::new($outputStream, $document, $false)
  try {
    $writer.add_OnNotification($notice)
    $writer.Write()
  } finally {
    $writer.Dispose()
  }
} finally {
  $outputStream.Dispose()
}
