# Table Share installer for Windows.
# Run in PowerShell:  irm https://raw.githubusercontent.com/johnnylragland-beep/table-share/main/install/install.ps1 | iex
$ErrorActionPreference = 'Stop'
$url = 'https://github.com/johnnylragland-beep/table-share/releases/latest/download/Table-Share-Setup.exe'
$out = Join-Path $env:TEMP 'Table-Share-Setup.exe'
Write-Host 'Downloading Table Share...' -ForegroundColor Cyan
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing
Write-Host 'Installing (it will open by itself when done)...' -ForegroundColor Cyan
Start-Process -FilePath $out -Wait
Write-Host 'Done! Table Share is on your desktop and in the Start menu. It updates itself.' -ForegroundColor Green
