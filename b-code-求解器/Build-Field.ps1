[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$buildRoot = Join-Path $PSScriptRoot 'build'
New-Item -ItemType Directory -Force -Path $buildRoot | Out-Null

$vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio/Installer/vswhere.exe'
$vcvars = $null
if (Test-Path -LiteralPath $vswhere) {
    $install = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if ($install) { $vcvars = Join-Path $install 'VC/Auxiliary/Build/vcvars64.bat' }
}
if (-not $vcvars) {
    $vcvars = Get-ChildItem -Path "$env:ProgramFiles/Microsoft Visual Studio" -Filter vcvars64.bat -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notlike '*.old*' } | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $vcvars) { throw 'Install Visual Studio with Desktop development with C++ and a Windows SDK.' }

Get-Process NomosBattleField -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($buildRoot, [StringComparison]::OrdinalIgnoreCase) } |
    Stop-Process -Force -ErrorAction SilentlyContinue

$include = Join-Path $PSScriptRoot 'include'
$source = Join-Path $PSScriptRoot 'src\frontline_field.cpp'
$batch = Join-Path $buildRoot 'compile-field.cmd'
$commands = @"
@echo off
chcp 65001 >nul
call "$vcvars" >nul
if errorlevel 1 exit /b 1
cd /d "$buildRoot"
cl /nologo /std:c++17 /O2 /Oi /Ot /GL /fp:precise /EHsc /W4 /utf-8 /MT /I"$include" "$source" /Fe:NomosBattleField.exe /link /LTCG
if errorlevel 1 exit /b 1
"@
[IO.File]::WriteAllText($batch, ($commands -replace "`r?`n", "`r`n") + "`r`n", [Text.UTF8Encoding]::new($false))
& cmd.exe /d /c $batch
if ($LASTEXITCODE -ne 0) { throw 'Battle field C++ build failed' }
