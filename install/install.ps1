# Table Share installer for Windows.
# Run in PowerShell:  irm http://100.70.228.119/johnnylragland-beep/table-share/install.ps1 | iex
$ErrorActionPreference = 'Stop'
$url = 'http://100.70.228.119/johnnylragland-beep/table-share/Table-Share-Setup.exe'
$out = Join-Path $env:TEMP 'Table-Share-Setup.exe'
Write-Host 'Downloading Table Share...' -ForegroundColor Cyan
Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing
Write-Host 'Installing (it will open by itself when done)...' -ForegroundColor Cyan
Start-Process -FilePath $out -Wait
Write-Host 'Done! Table Share is on your desktop and in the Start menu. It updates itself.' -ForegroundColor Green
