[CmdletBinding()]
param([switch]$IfNeeded)
$ErrorActionPreference = 'Stop'
$build = Join-Path $PSScriptRoot 'build'
$source = Join-Path $PSScriptRoot 'src/frontline_cuda.cu'
$frameHeader = Join-Path $PSScriptRoot 'src/frontline_frame.hpp'
$poolHeader = Join-Path $PSScriptRoot 'include/thread_pool.hpp'
$sha = [Security.Cryptography.SHA256]::Create()
try {
    $inputs = [IO.File]::ReadAllBytes($source) + [IO.File]::ReadAllBytes($frameHeader) + [IO.File]::ReadAllBytes($poolHeader) + [IO.File]::ReadAllBytes($PSCommandPath)
    $digest = [BitConverter]::ToString($sha.ComputeHash([byte[]]$inputs)).Replace('-', '').ToLowerInvariant()
} finally {
    $sha.Dispose()
}
$target = Join-Path $build "frontline-cuda-$digest.node"
if ($IfNeeded -and (Test-Path -LiteralPath $target)) { return }
if (-not $env:CUDA_PATH) {
    $candidate = Get-ChildItem 'C:\Program Files\NVIDIA GPU Computing Toolkit\CUDA' -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1 -ExpandProperty FullName
    if ($candidate) { $env:CUDA_PATH = $candidate }
}
if (-not $env:CUDA_PATH) { throw 'Set CUDA_PATH to the NVIDIA CUDA Toolkit installation to build the frontline GPU solver.' }
$nvcc = Join-Path $env:CUDA_PATH 'bin/nvcc.exe'
$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$vs = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
$vcvars = Join-Path $vs 'VC/Auxiliary/Build/vcvars64.bat'
New-Item -ItemType Directory -Force -Path $build | Out-Null
$stage = Join-Path $build ("cuda-build-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stage | Out-Null
$batch = Join-Path $stage 'compile-cuda.cmd'
$nodeVersion = (& node -p 'process.versions.node').Trim()
$headers = Join-Path $env:LOCALAPPDATA "node-gyp/Cache/$nodeVersion"
if (-not (Test-Path (Join-Path $headers 'include/node/node_api.h'))) { throw 'Install the matching Node development headers with node-gyp install.' }
$command = @"
@echo off
chcp 65001 >nul
call "$vcvars" >nul
if errorlevel 1 exit /b 1
cd /d "$stage"
"$nvcc" -std=c++17 -O3 --default-stream per-thread --fmad=false --prec-div=true --prec-sqrt=true -gencode arch=compute_75,code=compute_75 -gencode arch=compute_89,code=sm_89 -shared -I"$headers/include/node" -I"$PSScriptRoot/include" -Xcompiler /utf-8 "$source" "$headers/x64/node.lib" -o NomosFrontlineCuda.node
"@
[IO.File]::WriteAllText($batch, ($command -replace "\r?\n", "`r`n") + "`r`n", [Text.UTF8Encoding]::new($false))
& cmd.exe /d /c $batch
if ($LASTEXITCODE -ne 0) { throw 'CUDA solver build failed' }
$compiled = Join-Path $stage 'NomosFrontlineCuda.node'
try {
    [IO.File]::Move($compiled, $target)
} catch [IO.IOException] {
    if (-not (Test-Path -LiteralPath $target)) { throw }
    if (-not $IfNeeded) { [IO.File]::Replace($compiled, $target, $null) }
}
$stagePath = (Resolve-Path -LiteralPath $stage).Path
if ((Split-Path -Parent $stagePath) -eq (Resolve-Path -LiteralPath $build).Path -and (Split-Path -Leaf $stagePath) -match '^cuda-build-[0-9a-f]{32}$') {
    Remove-Item -LiteralPath $stagePath -Recurse -Force
}
