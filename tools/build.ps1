# Build all shipped runtime assets for dsh-taskbar-badge.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File tools\build.ps1
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

& (Join-Path $PSScriptRoot 'build-icons.ps1')

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $csc)) {
  throw "C# compiler not found: $csc (requires .NET Framework 4.x)"
}

$outExe = Join-Path $root 'bin\DshTaskbarBadge.exe'
$source = Join-Path $root 'native\DshTaskbarBadge.cs'
& $csc /nologo /target:exe /platform:x64 /optimize+ "/out:$outExe" $source
if ($LASTEXITCODE -ne 0) {
  throw "csc failed with exit code $LASTEXITCODE"
}

$icons = @(Get-ChildItem (Join-Path $root 'bin\icons') -Recurse -Filter *.ico)
if ($icons.Count -ne 200) {
  throw "Expected 200 badge icons, found $($icons.Count)"
}
if (-not (Test-Path -LiteralPath (Join-Path $root 'bin\DshTaskbarBadge.exe'))) {
  throw 'Helper executable was not produced.'
}

Write-Output "Built bin\DshTaskbarBadge.exe ($((Get-Item $outExe).Length) bytes) and $($icons.Count) icons."
