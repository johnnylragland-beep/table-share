# Publish a new version: bumps the version, pushes to GitHub, and GitHub
# Actions builds installers. Everyone's app updates itself within a few hours
# (or on next launch).
#   .\release.ps1            -> 1.0.0 -> 1.0.1
#   .\release.ps1 minor      -> 1.0.1 -> 1.1.0
param([ValidateSet('patch', 'minor', 'major')][string]$Bump = 'patch')
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
git add -A
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) { git commit -m "Changes for next release" }
npm version $Bump -m "Release v%s"
git push --follow-tags origin main
Write-Host "Pushed. Watch the build at: https://github.com/johnnylragland-beep/table-share/actions" -ForegroundColor Green
