[CmdletBinding()]
param(
    [ValidateRange(1024, 65535)][int]$Port = 8053,
    [switch]$FrontlineOnly
)
$ErrorActionPreference = 'Stop'
$nomosRoot = Split-Path -Parent $PSScriptRoot
$coreRoot = if ($env:NOMOS_CORE_DIR) { $env:NOMOS_CORE_DIR } else { Join-Path (Split-Path -Parent $nomosRoot) '2026-052-NomosCore' }
Push-Location $nomosRoot
try {
    if (-not (Test-Path (Join-Path $coreRoot 'b-code-内核/build/NomosHost.exe'))) {
        & (Join-Path $coreRoot 'b-code-内核/Build.ps1') -Action Build
        if ($LASTEXITCODE) { throw 'Core C++ build failed' }
    }
    if (-not (Test-Path (Join-Path $nomosRoot 'b-code-求解器/build/NomosBattleField.exe'))) {
        & (Join-Path $nomosRoot 'b-code-求解器/Build-Field.ps1')
        if ($LASTEXITCODE) { throw 'Battle field build failed' }
    }
    & npm.cmd run build
    if ($LASTEXITCODE) { throw 'TS build failed' }
    $nomosArgs = @((Join-Path $PSScriptRoot 'dist/cli.js'), 'start', '--port', "$Port")
    if ($FrontlineOnly) { $nomosArgs += '--frontline-only' }
    & node @nomosArgs
    if ($LASTEXITCODE) { throw 'Host startup failed' }
} finally {
    Pop-Location
}
