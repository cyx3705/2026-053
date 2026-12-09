[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    Write-Host '[1/6] Native solvers build (NomosBattleField + CUDA)...'
    powershell -NoProfile -ExecutionPolicy Bypass -File .\b-code-求解器\Build-Field.ps1
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    if ($env:NOMOS_FRONT_SOLVER -ne 'cpu') {
        powershell -NoProfile -ExecutionPolicy Bypass -File .\b-code-求解器\Build-Cuda.ps1 -IfNeeded
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }

    Write-Host '[2/6] TypeScript typechecks...'
    & .\node_modules\.bin\tsc.cmd -p b-code-对战宿主/tsconfig.json
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & .\node_modules\.bin\tsc.cmd -p b-code-对战宿主/tsconfig.ui.json
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & .\node_modules\.bin\tsc.cmd -p b-code-对战宿主/tsconfig.viewer.json
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host '[3/6] Bundling control panel, battle viewer, workers, and workflow host...'
    node b-code-对战宿主/build.mjs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host '[4/6] Running Python settlement geometry tests...'
    python b-code-对战视频/host/Test-Settlement.py
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host '[5/6] Running architecture and unit tests...'
    node --test b-code-对战宿主/tests/*.test.mjs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host '[6/6] Running live end-to-end battle host test...'
    node --test b-code-对战宿主/tests/battle-host.e2e.mjs
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host 'NomosBattle verification completed cleanly.'
} finally {
    Pop-Location
}
