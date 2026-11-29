$ErrorActionPreference = "Stop"
Write-Host "Building LunaTV Selene for Windows x64..."
Set-Location $PSScriptRoot
flutter pub get
flutter build windows --release

$outDir = Join-Path (Resolve-Path "..\..\dist") ""
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$bundleDir = "build\windows\x64\runner\Release"
$zipPath = Join-Path $outDir "LunaTV-Selene-windows-x64.zip"
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
Compress-Archive -Path "$bundleDir\*" -DestinationPath $zipPath -CompressionLevel Optimal
Write-Host "Done: $zipPath"
